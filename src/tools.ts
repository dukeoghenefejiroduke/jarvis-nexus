import fs from "node:fs";
import path from "node:path";
import { Config } from "./config.js";
import { ContextManager } from "./context.js";
import { FileManager } from "./fileManager.js";
import { generateImageWithGemini, parseDataUrlImage } from "./geminiProvider.js";
import { analyzeVisualFrameWithCloud } from "./groqProvider.js";
import { MindscapeService, UserProfile } from "./mindscape.js";
import type { MongoPersistenceManager } from "./mongoPersistence.js";
import { ToolDefinition } from "./models.js";
import type { WizeyWebSocketBridgeHub } from "./wsBridge.js";
import type { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";
import type { HardwareSyncBridge } from "../server/hardware/HardwareSyncBridge.js";
import {
  handleCulturalCompare,
  handleCulturalGeographic,
  handleCulturalRecommend,
  handleCulturalTrending,
} from "./qloo.js";
import { getRequiredConfirmationPhrase } from "./hardwareGate.js";
import { isPollutedScheduleTitle, validateCanonicalFact, validateMemoryWriteCandidate } from "./invariants.js";
import { isPublicDemo } from "./security.js";
import { AuditManager, MemoryStore, SkillRegistry, TaskStore, TimerStore } from "./stores.js";
import {
  diagnoseAndHealFile,
  generate3dScript,
  resolveSafeLaunchTarget,
  safeMathEvaluate,
  selfHealScript,
  validateAndRepair3dScript,
  webFetchExtract,
  webSearchQuick,
  webWorkflow,
} from "./webAndSelfHeal.js";

type ToolFn = (args: Record<string, unknown>) => Promise<unknown> | unknown;

function safeEvaluateArithmetic(expression: string): number {
  const tokens: string[] = [];
  let i = 0;
  while (i < expression.length) {
    const ch = expression[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if ("+-*/()".includes(ch)) {
      if (ch === "*" && expression[i + 1] === "*") {
        tokens.push("**");
        i += 2;
      } else {
        tokens.push(ch);
        i++;
      }
      continue;
    }
    const numMatch = expression.slice(i).match(/^\d+(\.\d+)?/);
    if (numMatch) {
      tokens.push(numMatch[0]);
      i += numMatch[0].length;
      continue;
    }
    throw new Error(`Unsupported character '${ch}' in expression.`);
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseExpr(): number {
    let val = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = consume();
      const right = parseTerm();
      val = op === "+" ? val + right : val - right;
    }
    return val;
  }

  function parseTerm(): number {
    let val = parsePower();
    while (peek() === "*" || peek() === "/") {
      const op = consume();
      const right = parsePower();
      if (op === "/") {
        if (right === 0) throw new Error("Division by zero.");
        val = val / right;
      } else {
        val = val * right;
      }
    }
    return val;
  }

  function parsePower(): number {
    const base = parseUnary();
    if (peek() === "**") {
      consume();
      const exp = parsePower();
      return base ** exp;
    }
    return base;
  }

  function parseUnary(): number {
    if (peek() === "-") {
      consume();
      return -parseUnary();
    }
    if (peek() === "+") {
      consume();
      return parseUnary();
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const tok = peek();
    if (tok === undefined) throw new Error("Unexpected end of expression.");
    if (tok === "(") {
      consume();
      const val = parseExpr();
      if (consume() !== ")") throw new Error("Mismatched parentheses.");
      return val;
    }
    const num = Number(tok);
    if (!Number.isNaN(num)) {
      consume();
      return num;
    }
    throw new Error(`Unexpected token '${tok}'.`);
  }

  const result = parseExpr();
  if (pos < tokens.length) {
    throw new Error(`Unexpected trailing token '${tokens[pos]}'.`);
  }
  return result;
}

export class ToolRegistry {
  private tools = new Map<string, ToolFn>();
  private definitions: ToolDefinition[] = [];
  public readonly mindscape: MindscapeService;
  private wsHub: WizeyWebSocketBridgeHub | null = null;
  private mongoPersistence: MongoPersistenceManager | null = null;
  private coreMemory: CoreBrainMemory | null = null;
  private hardwareBridge: HardwareSyncBridge | null = null;
  private timerStore: TimerStore = new TimerStore();

  constructor(
    private memoryStore: MemoryStore,
    private taskStore: TaskStore,
    private fileManager: FileManager,
    private skillRegistry: SkillRegistry,
    public readonly contextManager: ContextManager,
    mindscape?: MindscapeService,
    timerStore?: TimerStore
  ) {
    if (timerStore) this.timerStore = timerStore;
    this.mindscape =
      mindscape ??
      new MindscapeService(
        memoryStore,
        taskStore,
        fileManager,
        new AuditManager()
      );
    this.registerDefaultTools();
  }

  attachDeviceInfrastructure(deps: {
    wsHub?: WizeyWebSocketBridgeHub | null;
    mongoPersistence?: MongoPersistenceManager | null;
    coreMemory?: CoreBrainMemory | null;
    hardwareBridge?: HardwareSyncBridge | null;
    timerStore?: TimerStore | null;
  }): void {
    if (deps.wsHub !== undefined) this.wsHub = deps.wsHub;
    if (deps.mongoPersistence !== undefined) this.mongoPersistence = deps.mongoPersistence;
    if (deps.coreMemory !== undefined) this.coreMemory = deps.coreMemory;
    if (deps.hardwareBridge !== undefined) this.hardwareBridge = deps.hardwareBridge;
    if (deps.timerStore) this.timerStore = deps.timerStore;
  }

  getTimerStore(): TimerStore {
    return this.timerStore;
  }

  getCoreMemory(): CoreBrainMemory | null {
    return this.coreMemory;
  }

  getHardwareBridge(): HardwareSyncBridge | null {
    return this.hardwareBridge;
  }

  getWsHub(): WizeyWebSocketBridgeHub | null {
    return this.wsHub;
  }

  private activeContextUserId = "";
  private activeContextSessionId = "default";
  private activeGuestMode = false;
  private guardedSubExecutor:
    | ((toolName: string, args: Record<string, unknown>) => Promise<unknown>)
    | null = null;

  setGuardedSubExecutor(
    fn: ((toolName: string, args: Record<string, unknown>) => Promise<unknown>) | null
  ): void {
    this.guardedSubExecutor = fn;
  }

  private static readonly GUEST_ALLOWED_TOOLS = new Set([
    "web_search_quick",
    "web_fetch_extract",
    "calculate_expr",
    "calculator",
    "aida_translate_or_ocr_summary",
    "get_current_time",
    "get_time_context",
    "set_timer",
    "list_timers",
    "cancel_timer",
    "solve_payoff_matrix",
    "simulate_what_if",
    "simulate_kinematics",
    "worldmind_analyze_tradeoffs",
    "karen_tutor",
  ]);

  setActiveSessionContext(userId: string, sessionId = "default", guestMode = false): void {
    this.activeGuestMode = Boolean(guestMode);
    this.activeContextUserId = this.activeGuestMode ? "" : String(userId || "").trim();
    this.activeContextSessionId = String(sessionId || "default").trim() || "default";
  }

  getActiveSessionContext(): { userId: string; sessionId: string; guestMode: boolean } {
    return {
      userId: this.activeContextUserId,
      sessionId: this.activeContextSessionId,
      guestMode: this.activeGuestMode,
    };
  }

  register(
    name: string,
    description: string,
    parameters: Record<string, unknown>,
    fn: ToolFn
  ): void {
    this.tools.set(name, fn);
    this.definitions.push({ name, description, parameters });
  }

  getDefinitions(): ToolDefinition[] {
    return this.definitions;
  }

  async execute(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (this.activeGuestMode && !ToolRegistry.GUEST_ALLOWED_TOOLS.has(name)) {
      return {
        status: "blocked",
        code: "GUEST_MODE_RESTRICTED",
        error: `Guest Mode is chat-only (ask, search, translate, calculate across all 24 Faces). Tap "Unlock Full V.I.S.I.O.N." to create your account and unlock '${name}'.`,
      };
    }

    if (isPublicDemo()) {
      const restricted = new Set([
        "create_task",
        "update_task",
        "complete_task",
        "delete_task",
        "save_memory",
        "update_memory",
        "delete_memory",
        "rollback_snapshot",
        "quarantine_module",
        "sandbox_execute",
        "self_heal_script",
        "generate_3d_script",
        "update_jocasta_preferences",
        "update_user_profile",
        "defrag_optimize_store",
      ]);
      if (restricted.has(name)) {
        return { error: `Tool '${name}' is disabled in Public Demo mode.` };
      }
    }

    const fn = this.tools.get(name);
    if (!fn) return { error: `Tool '${name}' not found.` };
    try {
      const res = await fn(args || {});
      this.mindscape.watchdog.recordSuccess("tool_executor");
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.mindscape.watchdog.recordFailure("tool_executor", msg);
      return {
        status: "error",
        error: `Could not run '${name}': ${msg}`,
        why: msg,
        next_step: "Check your inputs or connection and press Retry.",
        retryable: true,
      };
    }
  }

  private registerDefaultTools(): void {
    const resolveDefaultTimezone = (): string => {
      const candidate = String(process.env.MINDSCAPE_TIMEZONE || "").trim() || "Africa/Lagos";
      try {
        new Intl.DateTimeFormat("en-NG", { timeZone: candidate }).format(new Date());
        return candidate;
      } catch {
        return "Africa/Lagos";
      }
    };
    const defaultTimezone = resolveDefaultTimezone();
    const defaultLocale = String(process.env.MINDSCAPE_LOCALE || "").trim() || "en-NG";

    this.register(
      "get_current_time",
      "Get the current date and time in the active timezone (defaults to Africa/Lagos).",
      {
        type: "object",
        properties: {
          timezone: { type: "string", description: "Optional IANA timezone override." },
          locale: { type: "string", description: "Optional BCP-47 locale override." },
        },
        required: [],
      },
      (args) => {
        const now = new Date();
        let tz = String(args?.timezone || "").trim() || defaultTimezone;
        let safeLocale = String(args?.locale || "").trim() || defaultLocale;
        try {
          new Intl.DateTimeFormat("en-NG", { timeZone: tz }).format(now);
        } catch {
          tz = defaultTimezone;
        }
        try {
          new Intl.DateTimeFormat(safeLocale).format(now);
        } catch {
          safeLocale = defaultLocale;
        }
        const parts = new Intl.DateTimeFormat("en-GB", {
          timeZone: tz,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        }).formatToParts(now);
        const pick = (type: string) => parts.find((p) => p.type === type)?.value || "00";
        const hh = pick("hour") === "24" ? "00" : pick("hour");
        const formattedLocal = `${pick("year")}-${pick("month")}-${pick("day")} ${hh}:${pick("minute")}:${pick("second")}`;
        return {
          iso: now.toISOString(),
          formatted: formattedLocal,
          timezone: tz,
          locale: safeLocale,
        };
      }
    );

    this.register(
      "get_time_context",
      "Get rich local time context including date, weekday, timezone (defaults to Africa/Lagos), and time-of-day period.",
      {
        type: "object",
        properties: {
          timezone: { type: "string", description: "Optional IANA timezone override." },
          locale: { type: "string", description: "Optional BCP-47 locale override." },
        },
        required: [],
      },
      (args) => {
        const now = new Date();
        const fallbackTz = defaultTimezone;
        let tz = String(args?.timezone || "").trim() || fallbackTz;
        const locale = String(args?.locale || "").trim() || defaultLocale;
        const validateTz = (candidate: string): string => {
          try {
            new Intl.DateTimeFormat(locale, { timeZone: candidate }).format(now);
            return candidate;
          } catch {
            return fallbackTz;
          }
        };
        tz = validateTz(tz);
        let safeLocale = locale;
        try {
          new Intl.DateTimeFormat(safeLocale).format(now);
        } catch {
          safeLocale = defaultLocale;
        }
        const hourPart = new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          hour: "numeric",
          hour12: false,
        }).formatToParts(now).find((p) => p.type === "hour")?.value;
        const hour = Number.isFinite(Number(hourPart)) ? Number(hourPart) % 24 : now.getHours();
        const period =
          hour < 5
            ? "late night"
            : hour < 12
              ? "morning"
              : hour < 17
                ? "afternoon"
                : hour < 21
                  ? "evening"
                  : "night";
        const weekday = now.toLocaleDateString(safeLocale, { weekday: "long", timeZone: tz });
        const dateStr = now.toLocaleDateString(safeLocale, {
          year: "numeric",
          month: "short",
          day: "numeric",
          timeZone: tz,
        });
        const timeStr = now.toLocaleTimeString(safeLocale, {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: tz,
        });
        return {
          status: "success",
          iso: now.toISOString(),
          formatted: `${weekday}, ${dateStr} at ${timeStr}`,
          date: dateStr,
          time: timeStr,
          weekday,
          timezone: tz,
          locale: safeLocale,
          period,
        };
      }
    );

    this.register(
      "calculate_expr",
      "Safely evaluate arithmetic, math functions (sqrt, sin, cos, log, pow), percentages, and unit/temperature conversions.",
      {
        type: "object",
        properties: {
          expression: {
            type: "string",
            description: "Math expression or unit conversion (e.g. 'sqrt(144) + 15', '10 km to miles', '15% of 240').",
          },
        },
        required: ["expression"],
      },
      (args) => safeMathEvaluate(String(args.expression || ""))
    );

    this.register(
      "web_search_quick",
      "Run a quick, SSRF-guarded public web lookup and return formatted search summaries and verified links.",
      {
        type: "object",
        properties: {
          query: { type: "string", description: "Topic or question to search." },
        },
        required: ["query"],
      },
      (args) => webSearchQuick(String(args.query || ""))
    );

    this.register(
      "set_reminder",
      "Create and persist a scheduled reminder for the operator.",
      {
        type: "object",
        properties: {
          title: { type: "string", description: "Reminder description." },
          due_at: { type: "string", description: "Optional due time/date label (e.g. 'tomorrow 9am' or ISO timestamp)." },
          priority: { type: "string", description: "low, medium, high, or critical." },
          category: { type: "string", description: "e.g. general, coursework, meeting." },
        },
        required: ["title"],
      },
      (args) => {
        if (isPublicDemo()) {
          return {
            status: "error",
            message: "State modification is disabled in Public Demo mode.",
          };
        }
        const rawTitle = String(args.title || "").trim();
        if (isPollutedScheduleTitle(rawTitle)) {
          return {
            status: "rejected_by_memory_gate",
            blocked: true,
            reason: "polluted_schedule_title",
            message: "Rejected reminder title by the memory gate; nothing was saved.",
          };
        }
        try {
          const rec = this.mindscape.reminderStore.createReminder(
            rawTitle,
            args.due_at ? String(args.due_at) : null,
            args.priority ? String(args.priority) : "medium",
            args.category ? String(args.category) : "general"
          );
          return {
            status: "success",
            reminder: rec,
            message: `Reminder #${rec.id} scheduled: '${rec.title}'${rec.due_at ? ` (${rec.due_at})` : ""}.`,
          };
        } catch (err) {
          return {
            status: "error",
            message: err instanceof Error ? err.message : String(err),
          };
        }
      }
    );

    this.register(
      "list_reminders",
      "List saved operator reminders (filter optionally by status: pending, completed, all).",
      {
        type: "object",
        properties: {
          status: { type: "string" },
        },
        required: [],
      },
      (args) => {
        const status = args.status ? String(args.status) : "pending";
        const reminders = this.mindscape.reminderStore.listReminders(status);
        return {
          status: "success",
          filter: status,
          count: reminders.length,
          reminders,
        };
      }
    );

    this.register(
      "complete_reminder",
      "Mark a persisted reminder as completed by ID.",
      {
        type: "object",
        properties: {
          id: { type: "integer" },
        },
        required: ["id"],
      },
      (args) => {
        if (isPublicDemo()) {
          return {
            status: "error",
            message: "State modification is disabled in Public Demo mode.",
          };
        }
        const id = Number(args.id);
        const rec = id ? this.mindscape.reminderStore.completeReminder(id) : null;
        return rec
          ? { status: "success", reminder: rec, message: `Reminder #${id} completed.` }
          : { status: "error", message: `Reminder #${id} not found.` };
      }
    );

    this.register(
      "open_app_or_url",
      "Validate and prepare a safe app launch, deep link, or public HTTPS link action for the HUD (YouTube, WhatsApp/wa.me, Gmail/mailto:, Google Search, Maps/directions, Phone tel:, Calendar, GitHub, or https URL).",
      {
        type: "object",
        properties: {
          target: { type: "string", description: "App name/intent (e.g. 'youtube lo-fi', 'directions to Golden Gate', 'tel:+15551234567', 'mailto:user@example.com') or public https URL." },
          query: { type: "string", description: "Optional search/message query parameter." },
        },
        required: ["target"],
      },
      (args) =>
        resolveSafeLaunchTarget(
          String(args.target || ""),
          args.query ? String(args.query) : undefined
        )
    );

    this.register(
      "check_proactive_nudges",
      "Check due/upcoming reminders, priority tasks, and coursework deadlines to surface proactive operator nudges.",
      { type: "object", properties: {}, required: [] },
      () => this.mindscape.checkProactiveNudges()
    );

    this.register(
      "set_timer",
      "Start a local countdown timer (works 100% offline).",
      {
        type: "object",
        properties: {
          seconds: { type: "number", description: "Duration in seconds." },
          minutes: { type: "number", description: "Optional duration in minutes." },
          label: { type: "string", description: "Timer label." },
        },
      },
      (args) => {
        const secs =
          args.seconds !== undefined
            ? Number(args.seconds)
            : args.minutes !== undefined
              ? Number(args.minutes) * 60
              : 60;
        const timer = this.timerStore.setTimer(secs, String(args.label || "Timer"));
        return {
          status: "success",
          timer,
          message: `Timer #${timer.id} ('${timer.label}') set for ${timer.duration_seconds}s.`,
        };
      }
    );

    this.register(
      "list_timers",
      "List all local countdown timers with remaining seconds.",
      { type: "object", properties: {}, required: [] },
      () => {
        const timers = this.timerStore.listTimers();
        return { status: "success", count: timers.length, timers };
      }
    );

    this.register(
      "cancel_timer",
      "Cancel a running countdown timer by ID.",
      {
        type: "object",
        properties: { id: { type: "integer" } },
        required: ["id"],
      },
      (args) => {
        const rec = this.timerStore.cancelTimer(Number(args.id));
        return rec
          ? { status: "success", timer: rec, message: `Timer #${rec.id} cancelled.` }
          : { status: "error", message: `Timer #${args.id} not found.` };
      }
    );

    this.register(
      "calculator",
      "Perform safe mathematical calculations.",
      {
        type: "object",
        properties: {
          expression: {
            type: "string",
            description: "The mathematical expression to evaluate.",
          },
        },
        required: ["expression"],
      },
      (args) => {
        const expr = String(args.expression || "");
        try {
          const result = safeEvaluateArithmetic(expr.trim());
          return { expression: expr, result };
        } catch (err) {
          const ext = safeMathEvaluate(expr.trim());
          if (ext.status === "success") {
            return { expression: expr, result: ext.result };
          }
          return {
            expression: expr,
            error: `Invalid expression or calculation error: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }
    );

    this.register(
      "save_memory",
      "Save information to persistent local memory (categories: identity, preference, project, fact, task, general). Sensitive data requires confirmation unless confirmed=true.",
      {
        type: "object",
        properties: {
          key: { type: "string" },
          value: { type: "string" },
          category: { type: "string" },
          confirmed: { type: "boolean", description: "Explicit confirmation before saving sensitive health, identity, or credential info." },
          source_text: { type: "string", description: "Optional originating user utterance for memory-gate classification." },
        },
        required: ["key", "value"],
      },
      (args) => {
        const rawKey = String(args.key || "").trim();
        const rawValue = String(args.value || "").trim();
        const rawCategory = String(args.category || "general").trim() || "general";
        if (!rawKey || !rawValue) {
          return {
            status: "error",
            why: "Both key and value are required to save a memory.",
            next_step: "Provide what you want me to remember and I will save it.",
            message: "Memory key and value cannot be empty.",
          };
        }
        const gate = validateMemoryWriteCandidate({
          key: rawKey,
          value: rawValue,
          category: rawCategory,
          sourceText: typeof args.source_text === "string" ? args.source_text : undefined,
          allowShortCounter: true,
        });
        if (!gate.ok) {
          return {
            status: "rejected_by_memory_gate",
            persisted: false,
            reason: gate.reason || "invalid_canonical_fact",
            message: `Rejected by memory gate (${gate.reason || "invalid_canonical_fact"}): only clean explicit facts may be stored.`,
          };
        }
        const key = gate.normalizedKey;
        const value = gate.normalizedValue;
        const category = gate.category;
        const sensitiveRx = /\b(?:password|passcode|pin|secret|token|bvn|nin|ssn|credit_card|card_number|cvv|allergy|diagnosis|health_note|medical)\b/i;
        const looksSensitive = sensitiveRx.test(key) || sensitiveRx.test(value) || category.toLowerCase() === "health";
        if ((args.confirmed === false) || (looksSensitive && args.confirmed !== true)) {
          return {
            status: "confirmation_required",
            requires_confirmation: true,
            pending_save: { key, value, category },
            message: `This looks sensitive (${key}). Confirm if you want me to save '${key}': '${value}'?`,
          };
        }
        for (const alias of gate.supersededAliases) {
          this.memoryStore.deleteMemory(alias);
        }
        const success = this.memoryStore.saveMemory(key, value, category);
        return success
          ? {
              status: "success",
              saved: { key, value, category },
              message: `Saved memory '${key}' = '${value}' (category: '${category}').`,
            }
          : { status: "error", message: `Failed to save memory '${key}'.` };
      }
    );

    this.register(
      "get_memory",
      "Retrieve a specific memory record by key.",
      {
        type: "object",
        properties: { key: { type: "string" } },
        required: ["key"],
      },
      (args) => {
        const key = String(args.key || "");
        const rec = this.memoryStore.getMemory(key);
        return rec
          ? { status: "found", memory: rec }
          : { status: "not_found", message: `Memory '${key}' not found.` };
      }
    );

    this.register(
      "update_memory",
      "Update an existing memory key's value and/or category.",
      {
        type: "object",
        properties: {
          key: { type: "string" },
          value: { type: "string" },
          category: { type: "string" },
          source_text: { type: "string" },
        },
        required: ["key"],
      },
      (args) => {
        const rawKey = String(args.key || "").trim();
        let nextVal = args.value !== undefined ? String(args.value) : undefined;
        let nextCat = args.category !== undefined ? String(args.category) : undefined;
        let targetKey = rawKey;
        if (nextVal !== undefined) {
          const existingCat = nextCat || this.memoryStore.getMemory(rawKey)?.category || "general";
          const gate = validateMemoryWriteCandidate({
            key: rawKey,
            value: nextVal,
            category: existingCat,
            sourceText: typeof args.source_text === "string" ? args.source_text : undefined,
            allowShortCounter: true,
          });
          if (!gate.ok) {
            return {
              status: "rejected_by_memory_gate",
              persisted: false,
              reason: gate.reason || "invalid_canonical_fact",
              message: `Rejected by memory gate (${gate.reason || "invalid_canonical_fact"}).`,
            };
          }
          targetKey = gate.normalizedKey;
          nextVal = gate.normalizedValue;
          for (const alias of gate.supersededAliases) {
            if (alias !== rawKey) this.memoryStore.deleteMemory(alias);
          }
          if (targetKey !== rawKey && this.memoryStore.getMemory(rawKey)) {
            this.memoryStore.deleteMemory(rawKey);
            const created = this.memoryStore.saveMemory(targetKey, nextVal, existingCat);
            return created
              ? { status: "success", message: `Successfully updated memory '${targetKey}'.` }
              : { status: "error", message: `Memory '${rawKey}' update failed.` };
          }
        }
        const success = this.memoryStore.updateMemory(targetKey, nextVal, nextCat);
        return success
          ? { status: "success", message: `Successfully updated memory '${targetKey}'.` }
          : {
              status: "error",
              message: `Memory '${rawKey}' not found or update failed.`,
            };
      }
    );

    this.register(
      "delete_memory",
      "Delete a memory item by key.",
      {
        type: "object",
        properties: { key: { type: "string" } },
        required: ["key"],
      },
      (args) => {
        const key = String(args.key || "");
        const success = this.memoryStore.deleteMemory(key);
        return success
          ? { status: "success", message: `Successfully deleted memory '${key}'.` }
          : { status: "error", message: `Memory '${key}' not found.` };
      }
    );

    this.register(
      "search_memory",
      "Search stored memories by query string and optional category.",
      {
        type: "object",
        properties: {
          query: { type: "string" },
          category: { type: "string" },
        },
        required: ["query"],
      },
      (args) => {
        const query = String(args.query || "");
        const category = args.category ? String(args.category) : undefined;
        const results = this.memoryStore.searchMemory(query, category);
        return { query, category: category ?? null, results, count: results.length };
      }
    );

    this.register(
      "list_memories",
      "List all stored memories, optionally filtered by category.",
      {
        type: "object",
        properties: { category: { type: "string" } },
        required: [],
      },
      (args) => {
        const category = args.category ? String(args.category) : undefined;
        const memories = this.memoryStore.listMemories(category);
        return {
          category: category ?? null,
          memories,
          count: memories.length,
        };
      }
    );

    // File tools
    this.register(
      "list_files",
      "List all available files in the workspace directory.",
      { type: "object", properties: {}, required: [] },
      () => {
        const files = this.fileManager.listFiles();
        return { count: files.length, files };
      }
    );

    this.register(
      "read_file",
      "Read a concise preview (default 60 lines) of a workspace or project file (.txt, .md, .csv, .json, .js, .py, .ts). Summarize findings instead of pasting entire large files. Automatically searches by basename or keyword if exact path is missing.",
      {
        type: "object",
        properties: {
          filename: { type: "string" },
          max_lines: { type: "integer" },
          keyword: {
            type: "string",
            description: "Optional fallback keyword to match in filenames or code snippets if the exact path is not found.",
          },
        },
        required: ["filename"],
      },
      (args) =>
        this.fileManager.readFileSmart(
          String(args.filename || ""),
          args.max_lines ? Math.min(80, Number(args.max_lines)) : 60,
          args.keyword ? String(args.keyword) : undefined
        )
    );

    this.register(
      "delete_file",
      "Delete a file inside the sandboxed workspace directory.",
      {
        type: "object",
        properties: {
          filename: { type: "string", description: "Workspace filename to delete." },
        },
        required: ["filename"],
      },
      (args) => {
        const filename = String(args.filename || "").trim();
        if (!filename) {
          return { status: "error", message: "Filename is required." };
        }
        const ok = this.fileManager.deleteFile(filename);
        return ok
          ? { status: "success", deleted: true, filename, message: `Deleted workspace file '${filename}'.` }
          : { status: "not_found", deleted: false, filename, message: `File '${filename}' was not found in the workspace.` };
      }
    );

    this.register(
      "inspect_csv",
      "Inspect a CSV file (row count, columns, sample rows, and numeric statistics).",
      {
        type: "object",
        properties: {
          filename: { type: "string" },
          sample_rows: { type: "integer" },
        },
        required: ["filename"],
      },
      (args) =>
        this.fileManager.inspectCsv(
          String(args.filename || ""),
          args.sample_rows ? Number(args.sample_rows) : 5
        )
    );

    this.register(
      "inspect_json",
      "Inspect a JSON file structure, keys, item count, and content summary.",
      {
        type: "object",
        properties: { filename: { type: "string" } },
        required: ["filename"],
      },
      (args) => this.fileManager.inspectJson(String(args.filename || ""))
    );

    this.register(
      "search_files",
      "Search workspace files for a text phrase or keyword snippet.",
      {
        type: "object",
        properties: {
          query: { type: "string" },
          extension: { type: "string" },
        },
        required: ["query"],
      },
      (args) => {
        const query = String(args.query || "");
        const ext = args.extension ? String(args.extension) : undefined;
        const results = this.fileManager.searchFiles(query, ext);
        return {
          query,
          extension: ext ?? null,
          results,
          count: results.length,
        };
      }
    );

    // Skill tools
    this.register(
      "list_skills",
      "List all available modular skills and their capabilities.",
      { type: "object", properties: {}, required: [] },
      () => {
        const skills = this.skillRegistry.listSkills();
        return { count: skills.length, skills };
      }
    );

    this.register(
      "get_skill_info",
      "Get detailed information, version, and required tools for a specific skill.",
      {
        type: "object",
        properties: { skill_name: { type: "string" } },
        required: ["skill_name"],
      },
      (args) => {
        const skillName = String(args.skill_name || "");
        const skill = this.skillRegistry.getSkill(skillName);
        return skill
          ? { status: "found", skill }
          : {
              status: "not_found",
              message: `Skill '${skillName}' not found.`,
            };
      }
    );

    // Task tools
    this.register(
      "create_task",
      "Create a new persistent task with title, description, priority, and optional due date.",
      {
        type: "object",
        properties: {
          title: { type: "string" },
          description: { type: "string" },
          priority: { type: "string" },
          due_at: { type: "string" },
        },
        required: ["title"],
      },
      (args) => {
        const title = String(args.title || "").trim();
        if (isPollutedScheduleTitle(title)) {
          return {
            status: "rejected_by_memory_gate",
            blocked: true,
            reason: "polluted_schedule_title",
            message: "Rejected task title by the memory gate; nothing was saved.",
          };
        }
        try {
          const taskId = this.taskStore.createTask(
            title,
            String(args.description || ""),
            String(args.priority || "medium"),
            "pending",
            args.due_at ? String(args.due_at) : null
          );
          return {
            status: "success",
            task_id: taskId,
            message: `Created task #${taskId}: ${title}`,
          };
        } catch (err) {
          return {
            status: "rejected_by_memory_gate",
            blocked: true,
            message: err instanceof Error ? err.message : String(err),
          };
        }
      }
    );

    this.register(
      "get_task",
      "Retrieve a specific task by ID.",
      {
        type: "object",
        properties: { task_id: { type: "integer" } },
        required: ["task_id"],
      },
      (args) => {
        const tid = Number(args.task_id);
        const task = this.taskStore.getTask(tid);
        return task
          ? { status: "found", task }
          : { status: "not_found", message: `Task #${tid} not found.` };
      }
    );

    this.register(
      "update_task",
      "Update an existing task.",
      {
        type: "object",
        properties: {
          task_id: { type: "integer" },
          title: { type: "string" },
          description: { type: "string" },
          status: { type: "string" },
          priority: { type: "string" },
          due_at: { type: "string" },
        },
        required: ["task_id"],
      },
      (args) => {
        const tid = Number(args.task_id);
        const success = this.taskStore.updateTask(tid, {
          title: args.title !== undefined ? String(args.title) : undefined,
          description:
            args.description !== undefined
              ? String(args.description)
              : undefined,
          status: args.status !== undefined ? String(args.status) : undefined,
          priority:
            args.priority !== undefined ? String(args.priority) : undefined,
          due_at: args.due_at !== undefined ? String(args.due_at) : undefined,
        });
        return success
          ? { status: "success", message: `Successfully updated task #${tid}.` }
          : {
              status: "error",
              message: `Task #${tid} not found or update failed.`,
            };
      }
    );

    this.register(
      "complete_task",
      "Mark a task as completed by ID.",
      {
        type: "object",
        properties: { task_id: { type: "integer" } },
        required: ["task_id"],
      },
      (args) => {
        const tid = Number(args.task_id);
        const success = this.taskStore.completeTask(tid);
        return success
          ? { status: "success", message: `Task #${tid} is now completed.` }
          : { status: "error", message: `Task #${tid} not found.` };
      }
    );

    this.register(
      "delete_task",
      "Delete a task by ID.",
      {
        type: "object",
        properties: { task_id: { type: "integer" } },
        required: ["task_id"],
      },
      (args) => {
        const tid = Number(args.task_id);
        const success = this.taskStore.deleteTask(tid);
        return success
          ? { status: "success", message: `Successfully deleted task #${tid}.` }
          : { status: "error", message: `Task #${tid} not found.` };
      }
    );

    this.register(
      "list_tasks",
      "List tasks, optionally filtered by status and/or priority.",
      {
        type: "object",
        properties: {
          status: { type: "string" },
          priority: { type: "string" },
        },
        required: [],
      },
      (args) => {
        const status = args.status ? String(args.status) : undefined;
        const priority = args.priority ? String(args.priority) : undefined;
        const tasks = this.taskStore.listTasks(status, priority);
        return {
          status_filter: status ?? null,
          priority_filter: priority ?? null,
          tasks,
          count: tasks.length,
        };
      }
    );

    this.register(
      "search_tasks",
      "Search persistent tasks by query string.",
      {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
      (args) => {
        const query = String(args.query || "");
        const tasks = this.taskStore.searchTasks(query);
        return { query, tasks, count: tasks.length };
      }
    );

    // Context tool
    this.register(
      "get_project_context",
      "Retrieve aggregated project context (relevant memories, pending tasks, workspace files, and available skills).",
      {
        type: "object",
        properties: { query: { type: "string" } },
        required: [],
      },
      (args) =>
        this.contextManager.getProjectContext(
          args.query ? String(args.query) : undefined
        )
    );

    // Qloo tools
    this.register(
      "qloo_recommend",
      "Search Qloo for cultural recommendations across categories with optional explainability and location filtering.",
      {
        type: "object",
        properties: {
          query: { type: "string" },
          queries: { type: "array", items: { type: "string" } },
          seed_type: { type: "string" },
          target_type: { type: "string" },
          explainability: { type: "boolean" },
          location: { type: "string" },
        },
        required: [],
      },
      (args) => handleCulturalRecommend(args)
    );

    this.register(
      "qloo_trending",
      "Get currently trending cultural entities for a category.",
      {
        type: "object",
        properties: { category: { type: "string" } },
        required: [],
      },
      (args) => handleCulturalTrending(args)
    );

    this.register(
      "qloo_geographic",
      "Get location-filtered cultural recommendations for a specific city/region based on a seed entity ID.",
      {
        type: "object",
        properties: {
          location: { type: "string" },
          seed_entity_id: { type: "string" },
          target_type: { type: "string" },
        },
        required: ["location", "seed_entity_id"],
      },
      (args) => handleCulturalGeographic(args)
    );

    this.register(
      "qloo_compare",
      "Compare multiple interest entity IDs to generate cross-interest cultural recommendations and insights.",
      {
        type: "object",
        properties: {
          entity_ids: { type: "array", items: { type: "string" } },
          target_type: { type: "string" },
        },
        required: ["entity_ids"],
      },
      (args) => handleCulturalCompare(args)
    );

    // ---- J.A.R.V.I.S. Security & Housekeeping ----
    this.register(
      "encrypt_secret",
      "Encrypt sensitive text using authenticated AES-256-GCM encryption (J.A.R.V.I.S.).",
      {
        type: "object",
        properties: {
          plaintext: { type: "string" },
          passphrase: { type: "string" },
        },
        required: ["plaintext"],
      },
      (args) =>
        this.mindscape.encryptSecret(
          String(args.plaintext || ""),
          String(args.passphrase || "")
        )
    );

    this.register(
      "decrypt_secret",
      "Decrypt an AES-256-GCM token produced by encrypt_secret (J.A.R.V.I.S.).",
      {
        type: "object",
        properties: {
          token: { type: "string" },
          passphrase: { type: "string" },
        },
        required: ["token"],
      },
      (args) =>
        this.mindscape.decryptSecret(
          String(args.token || ""),
          String(args.passphrase || "")
        )
    );

    this.register(
      "scan_secrets",
      "Scan non-ignored workspace files (skipping .git, node_modules, dist, and .env by default) for exposed API keys, bearer tokens, private keys, and hardcoded credentials (J.A.R.V.I.S.).",
      {
        type: "object",
        properties: {
          scope: {
            type: "string",
            description: "Target scope or filename (default: 'workspace').",
          },
          include_env: {
            type: "boolean",
            description: "Whether to include .env files (default: false).",
          },
        },
        required: [],
      },
      (args) =>
        this.mindscape.scanSecrets(
          args.scope ? String(args.scope) : "workspace",
          Boolean(args.include_env)
        )
    );

    this.register(
      "audit_workspace_secrets",
      "Scan workspace artifacts for leaked API keys, tokens, or hardcoded credentials (J.A.R.V.I.S.).",
      { type: "object", properties: {}, required: [] },
      () => this.mindscape.auditWorkspaceSecrets()
    );

    this.register(
      "workspace_housekeeping",
      "Inspect workspace files for temporary/cache clutter (J.A.R.V.I.S.).",
      { type: "object", properties: {}, required: [] },
      () => this.mindscape.workspaceHousekeeping()
    );

    // ---- E.D.I.T.H. Game Theory & Simulation ----
    this.register(
      "solve_payoff_matrix",
      "Solve a 2-player strategic payoff matrix for dominant strategies, pure Nash equilibria, maximin, and 2x2 mixed equilibria (E.D.I.T.H.).",
      {
        type: "object",
        properties: {
          matrix: {
            type: "array",
            description: "2D payoff matrix where each cell is [rowPayoff, colPayoff] or a numeric scalar.",
            items: {
              type: "array",
              items: {},
            },
          },
          row_strategies: { type: "array", items: { type: "string" } },
          col_strategies: { type: "array", items: { type: "string" } },
        },
        required: ["matrix"],
      },
      (args) =>
        this.mindscape.solvePayoffMatrix({
          matrix: (args.matrix as Array<Array<unknown>>) || [],
          row_strategies: args.row_strategies as string[] | undefined,
          col_strategies: args.col_strategies as string[] | undefined,
        })
    );

    this.register(
      "simulate_what_if",
      "Run a Monte Carlo what-if outcome or deadline/schedule risk simulation returning expected value, P10/P50/P90 percentiles, on-time probability, and recommended contingency plan (E.D.I.T.H. / F.R.I.D.A.Y. / MISS MINUTES).",
      {
        type: "object",
        properties: {
          base_value: { type: "number" },
          mean_return: { type: "number" },
          volatility: { type: "number" },
          trials: { type: "integer" },
          horizon_steps: { type: "integer" },
          mode: { type: "string", description: "'financial', 'outcome', or 'schedule'." },
          scenario: { type: "string" },
          hours_available: { type: "number" },
          tasks_count: { type: "integer" },
          deadline_hours: { type: "number" },
        },
        required: [],
      },
      (args) =>
        this.mindscape.simulateWhatIf({
          base_value:
            args.base_value !== undefined ? Number(args.base_value) : undefined,
          mean_return:
            args.mean_return !== undefined ? Number(args.mean_return) : undefined,
          volatility:
            args.volatility !== undefined ? Number(args.volatility) : undefined,
          trials: args.trials !== undefined ? Number(args.trials) : undefined,
          horizon_steps:
            args.horizon_steps !== undefined
              ? Number(args.horizon_steps)
              : undefined,
          mode:
            args.mode === "schedule" || args.mode === "outcome" || args.mode === "financial"
              ? args.mode
              : undefined,
          scenario: args.scenario ? String(args.scenario) : undefined,
          hours_available:
            args.hours_available !== undefined
              ? Number(args.hours_available)
              : undefined,
          tasks_count:
            args.tasks_count !== undefined ? Number(args.tasks_count) : undefined,
          deadline_hours:
            args.deadline_hours !== undefined
              ? Number(args.deadline_hours)
              : undefined,
        })
    );

    // ---- U. Maintenance, Defrag & Visual Media ----
    this.register(
      "defrag_optimize_store",
      "Compact memory and task indices and report workspace fragmentation metrics (U.).",
      { type: "object", properties: {}, required: [] },
      () => this.mindscape.defragOptimizeStore()
    );

    this.register(
      "inspect_audit_traces",
      "Inspect recent application/audit execution events and worker error traces (U.).",
      {
        type: "object",
        properties: { limit: { type: "integer" } },
        required: [],
      },
      (args) =>
        this.mindscape.inspectAuditTraces(
          args.limit ? Number(args.limit) : 20
        )
    );

    this.register(
      "check_workspace_integrity",
      "Verify JSON syntax and file health across all workspace files (U.).",
      { type: "object", properties: {}, required: [] },
      () => this.mindscape.checkWorkspaceIntegrity()
    );

    this.register(
      "analyze_visual_media",
      "Scan and analyze captured webcam frames, screen captures, or uploaded images for equations, code, circuits, diagrams, or objects with structured HUD overlay callouts (K.A.R.E.N. / F.R.I.D.A.Y. / U.).",
      {
        type: "object",
        properties: {
          prompt: { type: "string" },
          mime_type: { type: "string" },
          size_kb: { type: "number" },
          label: { type: "string" },
          image_data: { type: "string" },
          mode: { type: "string" },
        },
        required: [],
      },
      async (args) => {
        const rawImage = args.image_data ? String(args.image_data).trim() : "";
        const parsedImage = rawImage ? parseDataUrlImage(rawImage) : null;
        if (!parsedImage) {
          return {
            status: "error",
            analyzer: "K.A.R.E.N. & F.R.I.D.A.Y. Multimodal Vision",
            message: "No valid image data provided. Attach or capture a real photo or screen frame to analyze.",
          };
        }

        const cloudRes = await analyzeVisualFrameWithCloud({
          image_data: rawImage,
          prompt: args.prompt ? String(args.prompt) : undefined,
          label: args.label ? String(args.label) : undefined,
        });
        if (cloudRes.ok && cloudRes.analysis) {
          return {
            status: "success",
            analyzer: "K.A.R.E.N. & F.R.I.D.A.Y. Multimodal Vision",
            mode: args.mode === "inspect" ? "inspect" : "scan",
            label: args.label ? String(args.label) : "visual_frame",
            mime_type: parsedImage.mimeType,
            approx_size_kb: Math.round((parsedImage.base64Data.length * 3) / 4 / 1024),
            provider_mode: cloudRes.provider_mode,
            analysis: cloudRes.analysis,
            observation: cloudRes.analysis,
          };
        }
        const errStr = cloudRes.error || "No cloud vision provider configured or reachable.";
        const isMissingKey = /api\s*key|unauthorized|invalid_api_key|\b401\b|\b403\b|missing|not configured/i.test(
          errStr
        );
        const reason = cloudRes.rate_limited
          ? `Rate limit / quota exhausted across active vision cloud models (${errStr}).`
          : isMissingKey
            ? `Missing or invalid vision API key (${errStr}).`
            : `Network or connection failure during vision analysis (${errStr}).`;
        const nextSteps = cloudRes.rate_limited
          ? "Wait for the rate-limit cooldown to expire, add a backup key, or retry shortly."
          : isMissingKey
            ? "Configure GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY in your environment and restart."
            : "Check device connectivity and retry.";
        const offlineText =
          `OFFLINE MODE ACTIVE\n\n` +
          `**Reason**: ${reason}\n\n` +
          `**Next Steps**: ${nextSteps}\n\n` +
          `*(Note: Synthetic visual observations are disabled in Offline Mode to prevent fabricated answers.)*`;
        return {
          status: "offline",
          offline: true,
          analyzer: "K.A.R.E.N. & F.R.I.D.A.Y. Multimodal Vision",
          mime_type: parsedImage.mimeType,
          provider_mode: cloudRes.rate_limited
            ? "Rate Limited Fallback (OFFLINE MODE ACTIVE - Vision Rate Limit 429)"
            : isMissingKey
              ? "Offline Fallback (OFFLINE MODE ACTIVE - Missing API Key)"
              : "Offline Fallback (OFFLINE MODE ACTIVE - Vision Network Failure)",
          callouts: [],
          guidance_steps: [nextSteps],
          analysis: offlineText,
          observation: offlineText,
          ...(cloudRes.rate_limited
            ? {
                rate_limited: true,
                retry_after_seconds: cloudRes.retry_after_seconds || 45,
              }
            : {}),
        };
      }
    );

    this.register(
      "generate_image",
      "Generate a real image from a text description using Google Gemini image synthesis (gemini-3.1-flash-lite-image).",
      {
        type: "object",
        properties: {
          prompt: {
            type: "string",
            description: "Detailed visual description of the image to generate.",
          },
          aspect_ratio: {
            type: "string",
            enum: ["1:1", "16:9", "9:16", "4:3", "3:4"],
            description: "Optional aspect ratio (default 1:1).",
          },
        },
        required: ["prompt"],
      },
      async (args) => {
        const prompt = String(args.prompt || "").trim();
        const aspectRatio = String(args.aspect_ratio || "1:1") as
          | "1:1"
          | "16:9"
          | "9:16"
          | "4:3"
          | "3:4";
        const out = await generateImageWithGemini({ prompt, aspectRatio });
        if (!out.ok || !out.dataUrl) {
          return {
            status: "error",
            message: out.error || "Image generation failed.",
          };
        }
        return {
          status: "success",
          provider: "google_gemini",
          model: "gemini-3.1-flash-lite-image",
          prompt,
          aspect_ratio: aspectRatio,
          mime_type: out.mimeType || "image/png",
          image_data_url: out.dataUrl,
          message: `Generated live image for "${prompt}" via Gemini.`,
        };
      }
    );

    // ---- D.U.M.-E. Watchdog & Virtual Kinematics ----
    this.register(
      "watchdog_status",
      "Check D.U.M.-E. worker supervisor health, failures, and circuit breaker states.",
      { type: "object", properties: {}, required: [] },
      () => ({ status: "success", workers: this.mindscape.watchdog.getStatus() })
    );

    this.register(
      "watchdog_recover",
      "Trigger D.U.M.-E. fire suppression to reset open circuit breakers and restart degraded workers.",
      {
        type: "object",
        properties: { worker: { type: "string" } },
        required: [],
      },
      (args) =>
        this.mindscape.watchdog.suppressFireAndRecover(
          args.worker ? String(args.worker) : undefined
        )
    );

    this.register(
      "simulate_kinematics",
      "Compute pure-software 2-link planar inverse/forward kinematics and smooth cubic trajectory waypoints (D.U.M.-E.).",
      {
        type: "object",
        properties: {
          target_x: { type: "number" },
          target_y: { type: "number" },
          l1: { type: "number" },
          l2: { type: "number" },
          steps: { type: "integer" },
        },
        required: ["target_x", "target_y"],
      },
      (args) =>
        this.mindscape.simulateKinematics({
          target_x: Number(args.target_x ?? 1),
          target_y: Number(args.target_y ?? 1),
          l1: args.l1 !== undefined ? Number(args.l1) : undefined,
          l2: args.l2 !== undefined ? Number(args.l2) : undefined,
          steps: args.steps !== undefined ? Number(args.steps) : undefined,
        })
    );

    // ---- U.L.T.R.O.N. Adversarial Red-Team ----
    this.register(
      "redteam_audit",
      "Run an unfiltered adversarial red-team audit scanning for secrets, dynamic code eval, DOM sinks, and missing rollback snapshots (U.L.T.R.O.N.).",
      {
        type: "object",
        properties: { scope: { type: "string" } },
        required: [],
      },
      (args) =>
        this.mindscape.redteamAudit(args.scope ? String(args.scope) : "workspace")
    );

    // ---- J.O.C.A.S.T.A. User Context & Preferences ----
    this.register(
      "get_user_profile",
      "Retrieve J.O.C.A.S.T.A.'s persistent user-preference and cognitive-load profile.",
      { type: "object", properties: {}, required: [] },
      () => ({ status: "success", profile: this.mindscape.getUserProfile() })
    );

    this.register(
      "update_jocasta_preferences",
      "Calibrate J.O.C.A.S.T.A. response depth, pacing, cognitive load, and preferred tone.",
      {
        type: "object",
        properties: {
          response_depth: { type: "string" },
          pacing: { type: "string" },
          cognitive_load: { type: "string" },
          preferred_tone: { type: "string" },
        },
        required: [],
      },
      (args) => ({
        status: "success",
        profile: this.mindscape.updateUserProfile({
          response_depth: args.response_depth as
            | UserProfile["response_depth"]
            | undefined,
          pacing: args.pacing as UserProfile["pacing"] | undefined,
          cognitive_load: args.cognitive_load as
            | UserProfile["cognitive_load"]
            | undefined,
          preferred_tone: args.preferred_tone
            ? String(args.preferred_tone)
            : undefined,
        }),
      })
    );

    // ---- K.A.R.E.N. Contextual HUD Copilot & Step-by-Step Tutor ----
    this.register(
      "karen_hud_brief",
      "Generate an immediate TL;DR, one-step command, micro-actions, and high-signal alerts for the active workspace context (K.A.R.E.N.).",
      {
        type: "object",
        properties: { active_file: { type: "string" } },
        required: [],
      },
      (args) =>
        this.mindscape.karenHudBrief(
          args.active_file ? String(args.active_file) : undefined
        )
    );

    this.register(
      "karen_tutor",
      "Run an interactive step-by-step engineering/coding lesson or mastery quiz with instant answer grading and persisted progress (K.A.R.E.N.).",
      {
        type: "object",
        properties: {
          topic: { type: "string" },
          action: { type: "string", description: "'start', 'next', 'quiz', 'answer', or 'status'." },
          answer: { type: "string", description: "Chosen option letter or text when action='answer'." },
        },
        required: [],
      },
      (args) =>
        this.mindscape.runKarenTutor({
          topic: args.topic ? String(args.topic) : undefined,
          action:
            args.action === "next" ||
            args.action === "quiz" ||
            args.action === "answer" ||
            args.action === "status"
              ? args.action
              : "start",
          answer: args.answer ? String(args.answer) : undefined,
        })
    );

    // ---- J.A.R.V.I.S. / V.E.R.O.N.I.C.A. Live Device Telemetry & Diagnostics ----
    this.register(
      "get_device_telemetry",
      "Read live device battery, network latency/online status, ordered model cascade health, workspace integrity, and upcoming deadlines. Optionally pass target_device (e.g. 'android', 'phone', 'windows', 'pc') to read a specific bound device's stored telemetry instead of the local caller.",
      {
        type: "object",
        properties: {
          include_integrity: { type: "boolean" },
          target_device: {
            type: "string",
            description: "Optional bound device ID or platform alias (e.g. 'android', 'phone', 'windows', 'pc').",
          },
        },
        required: [],
      },
      (args) => {
        const target = args.target_device ? String(args.target_device).trim() : "";
        if (target) {
          const base = this.mindscape.getDeviceDiagnostics(Config.GROQ_MODELS as unknown as string[]);
          const bound = this.hardwareBridge?.getBoundDeviceTelemetry(target) || null;
          const isAndroid = /\b(?:android|phone|mobile)\b/i.test(target);
          const canonicalTarget = isAndroid
            ? "bound_device/android"
            : `bound_device/${target.toLowerCase().replace(/^bound_device[/:_-]+/i, "")}`;
          if (bound) {
            const batt = bound.battery;
            const net = bound.network;
            const statusText = bound.online ? "online" : "offline (last reported)";
            const battAdvisory =
              typeof batt.level_pct === "number"
                ? `${bound.label} [${canonicalTarget}] battery: ${batt.level_pct}% (${batt.charging ? "charging" : "on battery"}), ${statusText}.`
                : `${bound.label} [${canonicalTarget}] is ${statusText}, awaiting battery reading.`;
            return {
              ...base,
              target_device: canonicalTarget,
              device_id: bound.device_id,
              platform: bound.platform,
              label: bound.label,
              online: bound.online,
              last_seen_at: bound.last_seen_at,
              source: "bound_device",
              device_telemetry: bound,
              battery: {
                level_pct: batt.level_pct,
                charging: batt.charging,
                source: canonicalTarget,
                online: bound.online,
                last_seen_at: bound.last_seen_at,
              },
              network: net,
              storage: bound.storage,
              advisories: [
                battAdvisory,
                ...(net.online === false
                  ? [`${bound.label} reports offline link.`]
                  : [`Network: ${net.effective_type || "unknown"}${typeof net.rtt_ms === "number" ? ` (${net.rtt_ms} ms RTT)` : ""}.`]),
              ],
            };
          }
          // Fallback to mongoPersistence bound device record if present
          const persisted = (this.mongoPersistence?.listDevices() || []).find((d) => {
            const hay = `${d.device_id} ${d.platform} ${d.label}`.toLowerCase();
            if (isAndroid) return /\b(android|phone|mobile)\b/.test(hay);
            return hay.includes(target.toLowerCase());
          });
          if (persisted) {
            return {
              ...base,
              target_device: canonicalTarget,
              device_id: persisted.device_id,
              platform: persisted.platform,
              label: persisted.label,
              online: persisted.online,
              last_seen_at: persisted.last_seen,
              source: "bound_device",
              battery: {
                level_pct: persisted.battery_pct ?? null,
                charging: null,
                source: canonicalTarget,
                online: persisted.online,
                last_seen_at: persisted.last_seen,
              },
              network: { online: persisted.online, effective_type: "unknown", rtt_ms: null },
              advisories: [
                typeof persisted.battery_pct === "number"
                  ? `${persisted.label} [${canonicalTarget}] battery: ${persisted.battery_pct}% (${persisted.online ? "online" : "offline, last reported"}).`
                  : `${persisted.label} [${canonicalTarget}] is registered (${persisted.online ? "online" : "offline"}), awaiting battery telemetry heartbeat.`,
              ],
            };
          }
          return {
            ...base,
            target_device: canonicalTarget,
            device_id: null,
            platform: isAndroid ? "android" : target.toLowerCase(),
            label: isAndroid ? "Android Device" : target,
            online: false,
            source: "bound_device",
            battery: {
              level_pct: null,
              charging: null,
              note: `No telemetry received yet from ${canonicalTarget}.`,
            },
            network: { online: false, effective_type: "unknown", rtt_ms: null },
            advisories: [
              `No telemetry received yet from ${canonicalTarget}. Open V.I.S.I.O.N. on that device so its 3s heartbeat reports real battery and network telemetry.`,
            ],
          };
        }
        return this.mindscape.getDeviceDiagnostics(Config.GROQ_MODELS as unknown as string[]);
      }
    );

    // ---- V.E.R.O.N.I.C.A. Snapshots, Rollback & Sandbox ----
    this.register(
      "create_snapshot",
      "Capture a point-in-time snapshot of memories, tasks, and workspace files (V.E.R.O.N.I.C.A.).",
      {
        type: "object",
        properties: { label: { type: "string" } },
        required: [],
      },
      (args) =>
        this.mindscape.createSnapshot(
          args.label ? String(args.label) : "manual_snapshot"
        )
    );

    this.register(
      "list_snapshots",
      "List all V.E.R.O.N.I.C.A. point-in-time snapshots.",
      { type: "object", properties: {}, required: [] },
      () => ({
        status: "success",
        snapshots: this.mindscape.listSnapshots(),
      })
    );

    this.register(
      "rollback_snapshot",
      "Roll back memories, tasks, and workspace files to a saved V.E.R.O.N.I.C.A. snapshot ID.",
      {
        type: "object",
        properties: { snapshot_id: { type: "string" } },
        required: ["snapshot_id"],
      },
      (args) =>
        this.mindscape.rollbackSnapshot(String(args.snapshot_id || ""))
    );

    this.register(
      "quarantine_module",
      "Quarantine a failing module or skill inside V.E.R.O.N.I.C.A. containment.",
      {
        type: "object",
        properties: {
          module_name: { type: "string" },
          reason: { type: "string" },
        },
        required: ["module_name"],
      },
      (args) =>
        this.mindscape.quarantineModule(
          String(args.module_name || ""),
          String(args.reason || "")
        )
    );

    this.register(
      "sandbox_execute",
      "Execute real JavaScript test, assertion, or async concurrency verification code inside an isolated V.E.R.O.N.I.C.A. VM context (supports Promise/await and bounded delay(ms)). Returns result, stdout, and execution_time_ms. Never pass trivial placeholder code like 'Hello from sandbox'.",
      {
        type: "object",
        properties: {
          code: {
            type: "string",
            description: "Executable JavaScript test script matching the operator's request (no dummy hello-world placeholders).",
          },
          timeout_ms: { type: "integer" },
        },
        required: ["code"],
      },
      async (args) => {
        const rawCode = String(args.code || "");
        if (
          /^(?:console\.log\s*\(\s*['"]hello(?:\s+from\s+sandbox|\s+world)?['"]\s*\)|return\s+['"]hello(?:\s+from\s+sandbox|\s+world)?['"]|['"]hello(?:\s+from\s+sandbox|\s+world)?['"])\s*;?$/i.test(
            rawCode.trim()
          )
        ) {
          return {
            status: "error",
            error:
              "Placeholder code rejected: execute the actual requested test script or a substantive async/concurrency verification script instead of a dummy 'Hello from sandbox' string.",
          };
        }
        return this.mindscape.sandboxExecuteAsync(
          rawCode,
          args.timeout_ms ? Number(args.timeout_ms) : 2000
        );
      }
    );

    // ---- Web Research, 3D Codegen & Self-Healing Loop ----
    this.register(
      "web_fetch_extract",
      "Safely fetch a public HTTP/HTTPS URL (SSRF-guarded) and extract title, headings, links, and text.",
      {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
      },
      (args) => webFetchExtract(String(args.url || ""))
    );

    this.register(
      "web_workflow",
      "Run a multi-URL safe web extraction research workflow.",
      {
        type: "object",
        properties: {
          urls: { type: "array", items: { type: "string" } },
          goal: { type: "string" },
        },
        required: ["urls"],
      },
      (args) =>
        webWorkflow(
          Array.isArray(args.urls) ? args.urls.map(String) : [],
          String(args.goal || "research")
        )
    );

    this.register(
      "generate_3d_script",
      "Generate a custom procedural build123d (Python) or Three.js (JavaScript) 3D geometry script in the sandboxed workspace. Call ONCE per request with the full assembly description in 'prompt' (e.g. 'dining table with 4 legs and 2 chairs') so all parts are generated in one cohesive script.",
      {
        type: "object",
        properties: {
          framework: {
            type: "string",
            description: "'threejs' (JavaScript) or 'build123d' (Python CAD).",
          },
          shape: {
            type: "string",
            description: "Descriptive slug of the requested 3D assembly (e.g. 'dining_table_set', 'chair', 'enclosure', 'drone', 'bookshelf', 'gear', 'bracket').",
          },
          prompt: {
            type: "string",
            description: "Full description of the 3D object or multi-part assembly and design requirements.",
          },
          filename: { type: "string" },
          radius: { type: "number" },
          width: { type: "number" },
          height: { type: "number" },
          depth: { type: "number" },
        },
        required: ["shape"],
      },
      (args) => {
        const shapeSlug = args.shape ? String(args.shape) : "custom";
        const existingFiles = this.fileManager
          .listFiles(false)
          .map((f) => f.name.toLowerCase());
        const targetFile = args.filename ? String(args.filename).toLowerCase() : "";
        let guardrailSnapId: string | undefined;
        if (
          this.mindscape.listSnapshots().length === 0 ||
          (targetFile && existingFiles.includes(targetFile))
        ) {
          const snap = this.mindscape.createSnapshot(`pre_3d_${shapeSlug}`);
          guardrailSnapId =
            typeof snap.snapshot_id === "string" ? snap.snapshot_id : undefined;
        }
        const generated = generate3dScript(this.fileManager, {
          framework: args.framework ? String(args.framework) : undefined,
          shape: args.shape ? String(args.shape) : undefined,
          prompt: args.prompt
            ? String(args.prompt)
            : args.description
              ? String(args.description)
              : undefined,
          filename: args.filename ? String(args.filename) : undefined,
          radius: args.radius !== undefined ? Number(args.radius) : undefined,
          width: args.width !== undefined ? Number(args.width) : undefined,
          height: args.height !== undefined ? Number(args.height) : undefined,
          depth: args.depth !== undefined ? Number(args.depth) : undefined,
        });
        const validation = validateAndRepair3dScript(this.fileManager, {
          prompt: args.prompt
            ? String(args.prompt)
            : args.description
              ? String(args.description)
              : undefined,
          shape: args.shape ? String(args.shape) : undefined,
          framework:
            typeof generated.framework === "string"
              ? generated.framework
              : args.framework
                ? String(args.framework)
                : undefined,
          filename:
            typeof generated.filename === "string"
              ? generated.filename
              : args.filename
                ? String(args.filename)
                : undefined,
          object_type:
            typeof generated.object_type === "string"
              ? generated.object_type
              : undefined,
          code: typeof generated.code === "string" ? generated.code : undefined,
          exported_symbols: generated.exported_symbols,
          width: args.width !== undefined ? Number(args.width) : undefined,
          height: args.height !== undefined ? Number(args.height) : undefined,
          depth: args.depth !== undefined ? Number(args.depth) : undefined,
          radius: args.radius !== undefined ? Number(args.radius) : undefined,
        });
        if (!validation.valid && !validation.result) {
          return {
            status: "error",
            message: "U.L.T.R.O.N. rejected the generated geometry because primary dimensions or structural checks could not be repaired.",
            ultron_validated: false,
            ultron_repaired_issues: validation.issues,
          };
        }
        const finalGenerated = validation.result || {
          ...generated,
          ultron_validated: true,
          ultron_repaired_issues: validation.issues,
        };
        try {
          const dDims = (finalGenerated.design_dimensions || {}) as Record<string, unknown>;
          const dStr = ["width", "depth", "height", "radius"]
            .filter((k) => typeof dDims[k] === "number")
            .map((k) => `${k} ${dDims[k]} ${dDims.unit || "units"}`)
            .join(" x ");
          const projectEntry = {
            project_name: String(finalGenerated.shape || finalGenerated.object_type || "3D CAD Project"),
            object_type: String(finalGenerated.object_type || "custom"),
            framework: String(finalGenerated.framework || "threejs"),
            filename: String(finalGenerated.filename || ""),
            dimensions: dStr || "default proportions",
            normalized_dimensions_m:
              (finalGenerated.normalized_dimensions_m as Record<string, unknown> | undefined) || null,
            bom_total_usd:
              typeof finalGenerated.bom_total_usd === "number" ? finalGenerated.bom_total_usd : null,
            bom_total_ngn:
              typeof finalGenerated.bom_total_ngn === "number" ? finalGenerated.bom_total_ngn : null,
            next_steps: Array.isArray(finalGenerated.build_steps)
              ? finalGenerated.build_steps.slice(0, 3).map(String)
              : ["Verify CAD dimensions and fabricate parts."],
            updated_at: new Date().toISOString(),
          };
          this.memoryStore.saveMemory(
            "barf_last_project",
            JSON.stringify(projectEntry),
            "project"
          );
          let historyList: Array<typeof projectEntry> = [];
          const existingHistory = this.memoryStore.getMemory("barf_project_history");
          if (existingHistory?.value) {
            try {
              const parsed = JSON.parse(existingHistory.value);
              if (Array.isArray(parsed)) historyList = parsed;
            } catch {
              historyList = [];
            }
          }
          const updatedHistory = [
            projectEntry,
            ...historyList.filter(
              (item) =>
                !(
                  item.filename === projectEntry.filename &&
                  String(item.dimensions || "") === projectEntry.dimensions
                )
            ),
          ].slice(0, 20);
          this.memoryStore.saveMemory(
            "barf_project_history",
            JSON.stringify(updatedHistory),
            "project"
          );
        } catch {
          // ignore non-critical memory record error
        }
        let designSceneState: Record<string, unknown> | null = null;
        try {
          if (this.coreMemory) {
            const uid = this.activeContextUserId || "";
            if (uid) {
              const sid = this.activeContextSessionId || "default";
            const existingScene = this.coreMemory.getSessionState(uid, sid).design_scene_state;
            const dDims = ((finalGenerated.design_dimensions as Record<string, unknown> | undefined) || {
              width: args.width ?? 1,
              height: args.height ?? 1,
              depth: args.depth ?? 1,
              radius: args.radius ?? 0.5,
            }) as Record<string, unknown>;
            const sceneId =
              String(args.scene_id || "").trim() ||
              existingScene?.scene_id ||
              `scene_${String(finalGenerated.object_type || shapeSlug).replace(/[^a-z0-9_]+/gi, "_").toLowerCase()}`;
            const rawColor =
              typeof args.color === "string"
                ? args.color
                : typeof args.prompt === "string"
                  ? args.prompt.match(/\b(red|gold|blue|cyan|green|amber|white|black|silver|titanium|chrome)\b/i)?.[1]
                  : undefined;
            const savedScene = this.coreMemory.saveDesignSceneState(uid, sid, {
              scene_id: sceneId,
              title: String(args.prompt || finalGenerated.shape || finalGenerated.object_type || "3D Design").slice(0, 120),
              object_type: String(finalGenerated.object_type || shapeSlug),
              dimensions: dDims,
              color: rawColor || existingScene?.color || "cyan",
              primitives: Array.isArray((finalGenerated as Record<string, unknown>).primitives)
                ? ((finalGenerated as Record<string, unknown>).primitives as Array<Record<string, unknown>>)
                : Array.isArray(finalGenerated.parts_summary)
                  ? finalGenerated.parts_summary.map((p, idx) => ({
                      id: `part_${idx + 1}`,
                      label: String(p),
                      shape: "box",
                    }))
                  : [],
              code: typeof finalGenerated.code === "string" ? finalGenerated.code : undefined,
              framework: String(finalGenerated.framework || "threejs"),
              filename: String(finalGenerated.filename || ""),
            });
              designSceneState = savedScene as unknown as Record<string, unknown>;
            }
          }
        } catch {
          // ignore non-critical scene state persistence error
        }
        return {
          ...finalGenerated,
          ...(guardrailSnapId ? { guardrail_snapshot_id: guardrailSnapId } : {}),
          ...(designSceneState ? { scene_spec: designSceneState } : {}),
        };
      }
    );

    this.register(
      "self_heal_script",
      "Execute a script inside a V.E.R.O.N.I.C.A. snapshot + sandbox; on failure route stderr to U. and U.L.T.R.O.N., patch, and re-verify or rollback.",
      {
        type: "object",
        properties: {
          code: { type: "string" },
          filename: { type: "string" },
        },
        required: ["code"],
      },
      (args) =>
        selfHealScript(this.mindscape, this.fileManager, {
          code: String(args.code || ""),
          filename: args.filename ? String(args.filename) : undefined,
        })
    );

    this.register(
      "diagnose_and_heal",
      "Snapshot a workspace file, scan for syntax/runtime/security defects, propose a verified fix (writing only when confirm_apply=true), and preserve rollback_snapshot_id (V.E.R.O.N.I.C.A.).",
      {
        type: "object",
        properties: {
          filename: { type: "string" },
          confirm_apply: { type: "boolean" },
        },
        required: ["filename"],
      },
      (args) =>
        diagnoseAndHealFile(this.mindscape, this.fileManager, {
          filename: String(args.filename || ""),
          confirm_apply: Boolean(args.confirm_apply),
        })
    );

    this.register(
      "barf_replay_project",
      "B.A.R.F. past project holographic memory replay: recalls prior CAD builds, memories, and pending/completed tasks matching an optional query.",
      {
        type: "object",
        properties: {
          query: { type: "string", description: "Optional project or topic filter." },
          limit: { type: "number", description: "Max items per category (1-15)." },
        },
        required: [],
      },
      (args) =>
        this.mindscape.replayProjectMemory(
          args.query ? String(args.query) : undefined,
          args.limit !== undefined ? Number(args.limit) : undefined
        )
    );

    this.register(
      "wizie_smart_home",
      "W.I.Z.E.Y. omni-device & smart-home bridge (WebSocket / Home Assistant / MQTT / LAN). Requires explicit operator confirmation before mutating any device state.",
      {
        type: "object",
        properties: {
          action: {
            type: "string",
            description: "list | status | turn_on | turn_off | set_brightness | set_temperature | configure | schedule",
          },
          device_id: { type: "string" },
          name: { type: "string" },
          kind: { type: "string" },
          type: { type: "string" },
          value: { type: "number" },
          endpoint_url: { type: "string" },
          mqtt_topic: { type: "string" },
          run_at: { type: "string" },
          delay_seconds: { type: "number" },
          scheduled_action: { type: "string" },
          confirmed: {
            type: "boolean",
            description: "Must be explicitly true after user confirms state change.",
          },
        },
        required: [],
      },
      async (args) => {
        const action = String(args.action || "list").toLowerCase();
        const mutating = action !== "list" && action !== "status";
        if (mutating && isPublicDemo()) {
          return {
            status: "error",
            message: "Smart-home mutations are disabled in Public Demo mode.",
          };
        }
        if (action === "list" || action === "status") {
          return this.mindscape.listSmartHomeDevices();
        }
        if (action === "schedule") {
          return this.mindscape.scheduleSmartHomeAction({
            device_id: String(args.device_id || "workshop_lights"),
            action: (String(args.scheduled_action || "turn_on") as
              | "turn_on"
              | "turn_off"
              | "set_brightness"
              | "set_temperature"),
            value: args.value !== undefined ? Number(args.value) : undefined,
            run_at: args.run_at ? String(args.run_at) : undefined,
            delay_seconds: args.delay_seconds !== undefined ? Number(args.delay_seconds) : undefined,
            confirmed: Boolean(args.confirmed),
          });
        }
        if (action === "configure") {
          return this.mindscape.configureSmartHomeDevice({
            id: args.device_id
              ? String(args.device_id)
              : String(args.name || "smart_device")
                  .trim()
                  .toLowerCase()
                  .replace(/[^a-z0-9_-]+/g, "_"),
            name: args.name ? String(args.name) : "Smart Device",
            kind: args.kind ? String(args.kind) : args.type ? String(args.type) : "light",
            type: args.type ? String(args.type) : undefined,
            endpoint_url: args.endpoint_url ? String(args.endpoint_url) : undefined,
            mqtt_topic: args.mqtt_topic ? String(args.mqtt_topic) : undefined,
          });
        }
        return this.mindscape.controlSmartHomeDevice({
          device_id: String(args.device_id || "workshop_lights"),
          action: action as "turn_on" | "turn_off" | "set_brightness" | "set_temperature",
          value: args.value !== undefined ? Number(args.value) : undefined,
          confirmed: Boolean(args.confirmed),
        });
      }
    );

    this.register(
      "mainframe_fleet_status",
      "M.A.I.N.F.R.A.M.E. user-owned device fleet & live hardware hub dashboard: reports live WebSocket bridges, Pi/Mini-PC Zigbee/Matter Hub nodes, Wearable sync, bound devices, and battery posture.",
      {
        type: "object",
        properties: {
          action: { type: "string", description: "status (default) | heartbeat" },
          device_id: { type: "string" },
          label: { type: "string" },
          device_type: { type: "string" },
          battery_pct: { type: "number" },
          charging: { type: "boolean" },
          online: { type: "boolean" },
          effective_type: { type: "string" },
        },
        required: [],
      },
      (args) => {
        const action = String(args.action || "status").toLowerCase();
        if (action === "heartbeat") {
          if (isPublicDemo()) {
            return {
              status: "error",
              message: "Fleet heartbeat recording is disabled in Public Demo mode.",
            };
          }
          return this.mindscape.recordFleetHeartbeat({
            device_id: args.device_id ? String(args.device_id) : undefined,
            label: args.label ? String(args.label) : undefined,
            device_type: args.device_type
              ? (String(args.device_type) as
                  | "phone"
                  | "laptop"
                  | "tablet"
                  | "desktop"
                  | "workstation")
              : undefined,
            battery_pct:
              args.battery_pct !== undefined ? Number(args.battery_pct) : undefined,
            charging:
              args.charging !== undefined ? Boolean(args.charging) : undefined,
            online: args.online !== undefined ? Boolean(args.online) : undefined,
            effective_type: args.effective_type
              ? String(args.effective_type)
              : undefined,
          });
        }
        const baseFleet = this.mindscape.getMainframeFleetStatus();
        const activeUid = this.activeContextUserId || "";
        const wsConnected = this.wsHub?.getConnectedDevices(activeUid || undefined) || [];
        const userHwStates = this.coreMemory?.listHardwareStates(activeUid) || [];
        const sharedHwStates = activeUid ? this.coreMemory?.listHardwareStates("") || [] : [];
        const hwStateMap = new Map(sharedHwStates.map((h) => [h.device_id, h]));
        for (const h of userHwStates) hwStateMap.set(h.device_id, h);
        const hwStates = Array.from(hwStateMap.values());
        const bridgeSnap = this.hardwareBridge?.getSnapshot(activeUid) || null;
        const boundDevices = this.mongoPersistence?.listDevices() || [];
        const smartHomeRes = this.mindscape.listSmartHomeDevices();
        const smartDevices = Array.isArray(smartHomeRes.devices)
          ? (smartHomeRes.devices as Array<{
              id: string;
              name: string;
              kind?: string;
              state?: string;
              bridge_connected?: boolean;
              online?: boolean;
            }>)
          : [];

        const inventoryMap = new Map<
          string,
          {
            device_id: string;
            label: string;
            source: string;
            protocol: string;
            status: string;
            online: boolean;
            last_seen_at?: string;
          }
        >();

        for (const wsDev of wsConnected) {
          const id = String(wsDev.device_id || "").toLowerCase();
          if (!id) continue;
          inventoryMap.set(id, {
            device_id: id,
            label: wsDev.label || wsDev.device_id,
            source: "websocket_bridge",
            protocol: wsDev.platform || wsDev.bridge_type || "wss",
            status: "online",
            online: true,
            last_seen_at: wsDev.last_heartbeat_at,
          });
        }

        for (const hw of hwStates) {
          const id = String(hw.device_id || "").toLowerCase();
          if (!id) continue;
          const isOnline = String(hw.status || "").toLowerCase() === "online";
          if (!isOnline && inventoryMap.has(id)) continue;
          if (!inventoryMap.has(id)) {
            inventoryMap.set(id, {
              device_id: id,
              label: hw.label || id,
              source: hw.source,
              protocol: hw.protocol || "wifi",
              status: hw.status,
              online: isOnline,
              last_seen_at: hw.last_seen_at,
            });
          }
        }

        for (const bd of boundDevices) {
          const id = String(bd.device_id || "").toLowerCase();
          if (!id) continue;
          if (!inventoryMap.has(id)) {
            inventoryMap.set(id, {
              device_id: id,
              label: bd.label || bd.device_id,
              source: "bound_device",
              protocol: bd.platform || "app",
              status: bd.online ? "online" : "offline",
              online: Boolean(bd.online),
              last_seen_at: bd.last_seen,
            });
          }
        }

        for (const sd of smartDevices) {
          const id = String(sd.id || "").toLowerCase();
          if (!id || !sd.bridge_connected) continue;
          if (!inventoryMap.has(id)) {
            inventoryMap.set(id, {
              device_id: id,
              label: sd.name,
              source: "smart_home_bridge",
              protocol: sd.kind || "mqtt_http",
              status: sd.state || "online",
              online: true,
            });
          }
        }

        const connectedInventory = Array.from(inventoryMap.values()).filter((d) => d.online);
        const hubNodesOnline = hwStates.filter(
          (h) => h.source === "local_hub" && String(h.status).toLowerCase() === "online"
        ).length;
        const wearableNodesOnline = hwStates.filter(
          (h) => h.source === "wearable" && String(h.status).toLowerCase() === "online"
        ).length;

        const baseDevices = Array.isArray(baseFleet.devices) ? baseFleet.devices : [];
        const activeFleetSessions = baseDevices.filter(
          (d: { online?: boolean; device_id?: string }) =>
            Boolean(d.online) && d.device_id !== "active_hud"
        ).length;

        return {
          ...baseFleet,
          live_ws_count: wsConnected.length,
          hub_connected: Boolean((bridgeSnap?.hub as { connected?: boolean } | undefined)?.connected) || hubNodesOnline > 0,
          hub_nodes_count: hubNodesOnline,
          wearable_connected:
            Boolean((bridgeSnap?.wearable as { connected?: boolean } | undefined)?.connected) || wearableNodesOnline > 0,
          wearable_nodes_count: wearableNodesOnline,
          bound_online_count: boundDevices.filter((d) => d.online).length,
          fleet_heartbeats_online_count: activeFleetSessions,
          total_connected_devices: connectedInventory.length,
          connected_inventory: connectedInventory,
          all_known_inventory: Array.from(inventoryMap.values()),
          smart_home_devices_configured: smartDevices.length,
          pending_confirmations_count: bridgeSnap?.pending_confirmations?.length ?? 0,
        };
      }
    );

    this.register(
      "hardware_actuate_device",
      "Check live Pi/Mini-PC Hub, Zigbee/Matter, Wearable, WebSocket, and smart-home devices or gate hardware actuation through K.E.V.I.N. MyApps ASK_FIRST confirmation before execution.",
      {
        type: "object",
        properties: {
          target_device: {
            type: "string",
            description: "Target device name or ID (e.g. 'pc light', 'workshop_lights', 'desk lamp', 'thermostat').",
          },
          action: {
            type: "string",
            description: "turn_on | turn_off | toggle | set_brightness | set_temperature | status",
          },
          value: { type: "number" },
          confirmed: {
            type: "boolean",
            description: "True only if the operator explicitly confirmed the write/actuation.",
          },
        },
        required: [],
      },
      async (args) => {
        if (isPublicDemo()) {
          return {
            status: "error",
            delivered: false,
            requires_confirmation: false,
            message: "Hardware actuation is disabled in Public Demo mode.",
          };
        }
        const targetRaw = String(args.target_device || "pc light").trim();
        const targetLower = targetRaw.toLowerCase();
        const action = String(args.action || "turn_on").trim().toLowerCase();
        const value = args.value !== undefined ? Number(args.value) : undefined;
        const confirmed = Boolean(args.confirmed);
        const isWrite = !["status", "list", "read"].includes(action);

        const isAndroidTorch =
          /\b(?:android_torch(?:_on|_off)?|android\s+(?:flashlight|flash\s*light|torch)|(?:phone|mobile)\s+(?:flashlight|flash\s*light|torch))\b/i.test(
            `${targetRaw} ${action}`
          ) ||
          (targetLower.includes("bound_device/android") && /\b(?:torch|flashlight|flash\s*light)\b/i.test(`${targetRaw} ${action}`));

        const activeCtxUid =
          (args.user_id ? String(args.user_id) : "") ||
          this.activeContextUserId ||
          "";
        const activeCtxSid =
          (args.session_id ? String(args.session_id) : "") ||
          this.activeContextSessionId ||
          "default";
        const explicitDevNum = targetRaw.match(/device\s*#?\s*(\d+)/i);
        const userDevicesForCtx =
          activeCtxUid && this.coreMemory ? this.coreMemory.listUserDevices(activeCtxUid) : [];
        const explicitUserDevice =
          (explicitDevNum
            ? userDevicesForCtx.find((d) => d.device_number === Number(explicitDevNum[1]))
            : null) ||
          userDevicesForCtx.find((d) => d.device_id.toLowerCase() === targetLower) ||
          null;

        if (isAndroidTorch) {
          const wantOff = /\b(?:off|disable|stop|false)\b/i.test(action) || action === "android_torch_off";
          const torchAction = wantOff ? "android_torch_off" : "android_torch_on";
          const torchValue = !wantOff;
          const androidWs =
            (explicitUserDevice && this.wsHub?.findTargetDevice(explicitUserDevice.device_id)) ||
            this.wsHub?.findTargetDevice("android") ||
            null;
          const androidBound =
            (explicitUserDevice && this.hardwareBridge?.getBoundDeviceTelemetry(explicitUserDevice.device_id)) ||
            this.hardwareBridge?.getBoundDeviceTelemetry("android") ||
            null;
          const canonicalId = explicitUserDevice ? explicitUserDevice.device_id : "bound_device/android";
          const canonicalLabel = explicitUserDevice
            ? `${explicitUserDevice.display_label} Flashlight (${explicitUserDevice.device_id})`
            : "Android Flashlight (bound_device/android)";
          const hwAvailable = Boolean(androidWs || androidBound?.online);

          // Pre-flight capability gate: reject explicitly unsupported torch or offline explicit Device #N honestly
          if (!wantOff && this.hardwareBridge) {
            const explicitUnsupported =
              androidBound?.capability_flags?.torch_supported === false ||
              explicitUserDevice?.capabilities?.torch_supported === false;
            if (explicitUnsupported) {
              return {
                status: "pre_flight_blocked",
                gatekeeper: "K.E.V.I.N.",
                device_id: canonicalId,
                target_device: canonicalLabel,
                requires_confirmation: false,
                hardware_connected: hwAvailable,
                missing_capability: "torch_supported",
                message: `${explicitUserDevice?.display_label || "This Android device"} reported that camera flashlight control is not supported. Connect a device with torch support to use this command.`,
              };
            }
            if (explicitUserDevice && !hwAvailable) {
              return {
                status: "pre_flight_blocked",
                gatekeeper: "K.E.V.I.N.",
                device_id: canonicalId,
                target_device: canonicalLabel,
                requires_confirmation: false,
                hardware_connected: false,
                missing_capability: "device_offline",
                message: `${explicitUserDevice.display_label} is currently offline. Open V.I.S.I.O.N. on that device first before toggling its flashlight.`,
              };
            }
          }

          // Fail closed immediately when no real hardware bridge is connected.
          if (!hwAvailable) {
            return {
              status: "unavailable",
              verified_executed: false,
              delivered: false,
              acknowledged: false,
              hardware_connected: false,
              bridge_executed: false,
              queued_for_polling: false,
              device_id: canonicalId,
              target_device: canonicalLabel,
              target: explicitUserDevice?.device_id || "android",
              command: "torch",
              value: torchValue,
              action: torchAction,
              message: "Hardware flashlight bridge is not connected. No action was executed.",
            };
          }

          if (!confirmed && !wantOff && this.hardwareBridge) {
            const decision = this.hardwareBridge.evaluateMyAppExecution({
              app_id: canonicalId,
              app_name: canonicalLabel,
              action: torchAction,
              is_write_or_actuation: true,
              payload: { target: explicitUserDevice?.device_id || "android", command: "torch", value: torchValue },
            });
            if (decision.status === "blocked") {
              return {
                status: "blocked",
                gatekeeper: "K.E.V.I.N.",
                device_id: canonicalId,
                target_device: canonicalLabel,
                proposed_action: torchAction,
                requires_confirmation: true,
                access_level: decision.access_level,
                hardware_connected: hwAvailable,
                message: decision.message,
              };
            }
            if (decision.status === "confirmation_required") {
              if (this.coreMemory && activeCtxUid) {
                this.coreMemory.setPendingAction(activeCtxUid, activeCtxSid, {
                  action_id: decision.confirmation_id || `act_${Date.now().toString(36)}`,
                  specialist: "wizey",
                  target_device_id: explicitUserDevice?.device_id || "android",
                  target_label: canonicalLabel,
                  command: "torch",
                  action: torchAction,
                  value: torchValue,
                  confirmation_id: decision.confirmation_id,
                  created_at: new Date().toISOString(),
                });
              }
              return {
                status: "confirmation_required",
                gatekeeper: "K.E.V.I.N.",
                confirmation_id: decision.confirmation_id,
                device_id: canonicalId,
                target_device: canonicalLabel,
                target: explicitUserDevice?.device_id || "android",
                proposed_action: torchAction,
                command: "torch",
                value: torchValue,
                requires_confirmation: true,
                access_level: decision.access_level,
                hardware_connected: hwAvailable,
                bridge_source: androidWs ? "websocket_bridge" : "http_polling_queue",
                message: `${decision.message} Target: '${canonicalLabel}' (${androidWs ? "Android WebSocket connected" : "Android HTTP heartbeat active"}). Reply \`confirm\` to proceed.`,
              };
            }
          }

          if (!confirmed && !wantOff) {
            if (this.coreMemory && activeCtxUid) {
              this.coreMemory.setPendingAction(activeCtxUid, activeCtxSid, {
                action_id: `act_${Date.now().toString(36)}`,
                specialist: "wizey",
                target_device_id: explicitUserDevice?.device_id || "android",
                target_label: canonicalLabel,
                command: "torch",
                action: torchAction,
                value: torchValue,
                created_at: new Date().toISOString(),
              });
            }
            return {
              status: "confirmation_required",
              gatekeeper: "K.E.V.I.N.",
              device_id: canonicalId,
              target_device: canonicalLabel,
              target: explicitUserDevice?.device_id || "android",
              proposed_action: torchAction,
              command: "torch",
              value: torchValue,
              requires_confirmation: true,
              hardware_connected: hwAvailable,
              message: `K.E.V.I.N. confirmation required before running '${torchAction}' on '${canonicalLabel}'. Reply 'confirm' to proceed.`,
            };
          }

          // Fail closed immediately when no real hardware bridge is connected.
          if (!hwAvailable) {
            return {
              status: "unavailable",
              verified_executed: false,
              delivered: false,
              acknowledged: false,
              hardware_connected: false,
              bridge_executed: false,
              queued_for_polling: false,
              device_id: canonicalId,
              target_device: canonicalLabel,
              target: explicitUserDevice?.device_id || "android",
              command: "torch",
              value: torchValue,
              action: torchAction,
              message: "Hardware flashlight bridge is not connected. No action was executed.",
            };
          }

          // Confirmed hardware bridge dispatch with explicit verification requirement.
          const targetDevId =
            explicitUserDevice?.device_id || androidWs?.device_id || androidBound?.device_id || "android";
          const targetDisplayLabel = explicitUserDevice?.display_label || `Android (${targetDevId})`;
          const queuedCmd = this.hardwareBridge?.enqueueDeviceCommand({
            target: explicitUserDevice?.device_id || "android",
            deviceId: targetDevId,
            command: "torch",
            action: torchAction,
            value: torchValue,
          });
          const requestId = queuedCmd?.request_id || `req_${Date.now().toString(36)}`;

          if (androidWs && this.wsHub) {
            const wsRes = await this.wsHub.sendDeviceCommand({
              target: explicitUserDevice?.device_id || "android",
              command: "torch",
              value: torchValue,
              action: torchAction,
              requestId,
              timeoutMs: 2000,
            });
            if (wsRes?.ok) {
              this.hardwareBridge?.ackDeviceCommand({
                request_id: requestId,
                device_id: wsRes.device_id,
                ok: true,
                message: wsRes.message,
              });
              return {
                status: "success",
                verified_executed: true,
                delivered: true,
                acknowledged: true,
                hardware_connected: true,
                bridge_executed: true,
                queued_for_polling: Boolean(queuedCmd),
                request_id: requestId,
                device_id: canonicalId,
                target_device: canonicalLabel,
                target: targetDevId,
                command: "torch",
                value: torchValue,
                action: torchAction,
                dispatch_mode: "websocket_and_queue",
                message: wsRes.message || `${targetDisplayLabel} flashlight set ${torchValue ? "ON" : "OFF"}.`,
                data: wsRes.data,
              };
            }
          }

          const pollAck =
            this.hardwareBridge && queuedCmd
              ? await this.hardwareBridge.waitForCommandAck(requestId, 2000)
              : null;
          if (pollAck?.ok) {
            return {
              status: "success",
              verified_executed: true,
              delivered: true,
              acknowledged: true,
              hardware_connected: true,
              bridge_executed: true,
              queued_for_polling: true,
              request_id: requestId,
              device_id: canonicalId,
              target_device: canonicalLabel,
              target: targetDevId,
              command: "torch",
              value: torchValue,
              action: torchAction,
              dispatch_mode: "http_polling_ack",
              message: pollAck.message || `${targetDisplayLabel} flashlight set ${torchValue ? "ON" : "OFF"}.`,
            };
          }

          return {
            status: "failed",
            verified_executed: false,
            delivered: false,
            acknowledged: false,
            hardware_connected: false,
            bridge_executed: false,
            queued_for_polling: false,
            request_id: requestId,
            device_id: canonicalId,
            target_device: canonicalLabel,
            target: targetDevId,
            command: "torch",
            value: torchValue,
            action: torchAction,
            message: "Hardware flashlight bridge did not acknowledge the request. No action was verified.",
          };
        }

        const wsConnected = this.wsHub?.getConnectedDevices() || [];
        const hwStates = this.coreMemory?.listHardwareStates(activeCtxUid) || [];
        const smartListRes = this.mindscape.listSmartHomeDevices();
        const smartDevices = Array.isArray(smartListRes.devices)
          ? (smartListRes.devices as Array<{
              id: string;
              name: string;
              kind?: string;
              state?: string;
              bridge_connected?: boolean;
              endpoint_url?: string;
            }>)
          : [];

        const scoreMatch = (id: string, label: string, extra = ""): number => {
          const hay = `${id} ${label} ${extra}`.toLowerCase();
          if (id.toLowerCase() === targetLower || label.toLowerCase() === targetLower) return 100;
          if (hay.includes(targetLower)) return 80;
          const tokens = targetLower.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
          if (tokens.length === 0) return 0;
          let hits = 0;
          for (const tok of tokens) {
            if (hay.includes(tok)) hits++;
          }
          if (hits === tokens.length) return 70;
          if (hits > 0) return 30 + hits * 10;
          return 0;
        };

        const wsMatch =
          this.wsHub?.findTargetDevice(targetLower) ||
          wsConnected
            .map((d) => ({ dev: d, score: scoreMatch(d.device_id, d.label || "", d.platform || "") }))
            .filter((x) => x.score >= 30)
            .sort((a, b) => b.score - a.score)[0]?.dev ||
          null;

        const hwMatch =
          hwStates
            .map((h) => ({ hw: h, score: scoreMatch(h.device_id, h.label, `${h.source} ${h.protocol}`) }))
            .filter((x) => x.score >= 30)
            .sort((a, b) => b.score - a.score)[0]?.hw || null;

        const smartMatch =
          smartDevices
            .map((s) => ({ dev: s, score: scoreMatch(s.id, s.name, s.kind || "") }))
            .filter((x) => {
              const tokens = targetLower.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
              return tokens.length >= 2 ? x.score >= 70 : x.score >= 40;
            })
            .sort((a, b) => b.score - a.score)[0]?.dev || null;

        const resolvedId =
          wsMatch?.device_id ||
          hwMatch?.device_id ||
          smartMatch?.id ||
          targetLower.replace(/[^a-z0-9_.-]+/g, "_");
        const resolvedLabel =
          hwMatch?.label ||
          wsMatch?.label ||
          smartMatch?.name ||
          targetRaw;

        // Honest pre-flight gate for unlinked AC/TV/CCTV/HVAC/camera appliances BEFORE asking confirmation
        const isUnlinkedApplianceOrCam =
          /\b(?:ac|air\s*cond(?:itioner)?|thermostat|hvac|tv|television|smart\s*tv|cctv|camera|rtsp|nvr|security\s*cam|surveillance|doorbell\s*cam)\b/i.test(
            targetLower
          );
        if (!confirmed && isWrite && isUnlinkedApplianceOrCam && this.hardwareBridge) {
          const preFlight = this.hardwareBridge.runPreFlightCheck({
            userId: activeCtxUid || undefined,
            targetQuery: targetRaw,
            action,
            smartDeviceLinked: Boolean(smartMatch?.bridge_connected || wsMatch?.capabilities?.includes("smart_home")),
          });
          if (!preFlight.ready) {
            return {
              status: "pre_flight_blocked",
              gatekeeper: "K.E.V.I.N.",
              device_id: preFlight.deviceId || resolvedId,
              target_device: preFlight.targetLabel,
              requires_confirmation: false,
              hardware_connected: false,
              bridge_source: preFlight.bridgeSource,
              missing_capability: preFlight.missingCapability,
              message: preFlight.reason,
            };
          }
        }

        // Hardware Specific Confirmation Gate before device offline check
        if (!confirmed && isWrite) {
          const decision = this.hardwareBridge?.evaluateMyAppExecution({
            app_id: resolvedId,
            app_name: resolvedLabel,
            action,
            is_write_or_actuation: true,
            payload: { target_device: targetRaw, ...(value !== undefined ? { value } : {}) },
          });
          if (decision?.status === "blocked") {
            return {
              status: "blocked",
              gatekeeper: "K.E.V.I.N.",
              device_id: resolvedId,
              target_device: resolvedLabel,
              requires_confirmation: true,
              access_level: decision.access_level,
              hardware_connected: Boolean(wsMatch || hwMatch?.status === "online" || smartMatch?.bridge_connected),
              message: decision.message,
            };
          }
          const confirmationId = decision?.confirmation_id || `act_${Date.now().toString(36)}`;
          const effectiveUid = activeCtxUid || "primary";
          if (this.coreMemory && effectiveUid) {
            this.coreMemory.setPendingAction(effectiveUid, activeCtxSid, {
              action_id: confirmationId,
              specialist: "wizey",
              target_device_id: resolvedId,
              target_label: resolvedLabel,
              command: action,
              action,
              value,
              confirmation_id: confirmationId,
              created_at: new Date().toISOString(),
            });
          }
          const reqPhrase = getRequiredConfirmationPhrase(action, resolvedLabel);
          return {
            status: "confirmation_required",
            gatekeeper: "K.E.V.I.N.",
            confirmation_id: confirmationId,
            device_id: resolvedId,
            target_device: resolvedLabel,
            proposed_action: action,
            requires_confirmation: true,
            access_level: decision?.access_level || "ASK_FIRST",
            hardware_connected: Boolean(wsMatch || hwMatch?.status === "online" || smartMatch?.bridge_connected),
            bridge_source: wsMatch
              ? "websocket_bridge"
              : hwMatch
                ? hwMatch.source
                : smartMatch?.bridge_connected
                  ? "smart_home_bridge"
                  : "unlinked",
            message: `K.E.V.I.N. confirmation required before running '${action}' on '${resolvedLabel}'. Say "${reqPhrase}" to proceed.`,
          };
        }

        // Confirmed write execution path — pre-flight gate on offline/unlinked hardware
        if (confirmed && isWrite && this.hardwareBridge) {
          const preFlight = this.hardwareBridge.runPreFlightCheck({
            userId: activeCtxUid || undefined,
            targetQuery: targetRaw,
            action,
            smartDeviceLinked: Boolean(smartMatch?.bridge_connected || wsMatch?.capabilities?.includes("smart_home")),
          });
          if (!preFlight.ready) {
            return {
              status: "device_offline",
              gatekeeper: "K.E.V.I.N.",
              device_id: preFlight.deviceId || resolvedId,
              target_device: preFlight.targetLabel,
              requires_confirmation: false,
              hardware_connected: false,
              bridge_source: preFlight.bridgeSource,
              missing_capability: preFlight.missingCapability,
              message: preFlight.reason,
            };
          }
        }

        // Confirmed write execution path
        if (wsMatch && this.wsHub) {
          const wsRes = await this.wsHub.sendCommand({
            device_id: wsMatch.device_id,
            action,
            ...(value !== undefined ? { value } : {}),
            timeoutMs: Number(args.timeout_ms) > 0 ? Number(args.timeout_ms) : 2500,
          });
          if (wsRes?.ok) {
            if (this.coreMemory && hwMatch) {
              this.coreMemory.upsertHardwareState({
                deviceId: hwMatch.device_id,
                source: hwMatch.source,
                label: hwMatch.label,
                protocol: hwMatch.protocol,
                status: action === "turn_off" ? "off" : "online",
                metrics: { ...hwMatch.metrics, last_action: action },
              });
            }
            return {
              status: "success",
              verified_executed: true,
              ack_status: "ack_ok",
              delivered: true,
              hardware_connected: true,
              bridge_executed: true,
              device_id: wsMatch.device_id,
              target_device: resolvedLabel,
              dispatch_mode: wsRes.dispatch_mode,
              message: wsRes.message || `Executed '${action}' on '${resolvedLabel}' over live WebSocket bridge.`,
              data: wsRes.data,
            };
          }
          if (wsRes && !wsRes.ok) {
            const isTimeout = wsRes.dispatch_mode === "websocket_ack_timeout";
            return {
              status: isTimeout ? "unknown" : "blocked",
              verified_executed: false,
              ack_status: isTimeout ? "unknown" : "denied",
              delivered: isTimeout,
              hardware_connected: true,
              bridge_executed: false,
              device_id: wsMatch.device_id,
              target_device: resolvedLabel,
              dispatch_mode: wsRes.dispatch_mode,
              message:
                wsRes.message ||
                (isTimeout
                  ? `Dispatched '${action}' to '${resolvedLabel}', but ACK status is unknown due to bridge timeout.`
                  : `Bridge denied '${action}' on '${resolvedLabel}'.`),
            };
          }
        }

        if (smartMatch) {
          const mappedAction: "turn_on" | "turn_off" | "set_brightness" | "set_temperature" =
            action === "turn_off"
              ? "turn_off"
              : action === "set_brightness" || action === "dim"
                ? "set_brightness"
                : action === "set_temperature"
                  ? "set_temperature"
                  : "turn_on";
          const smRes = await this.mindscape.controlSmartHomeDevice({
            device_id: smartMatch.id,
            action: mappedAction,
            value,
            confirmed: true,
          });
          return {
            ...smRes,
            target_device: resolvedLabel,
          };
        }

        if (hwMatch) {
          const wsDelivered =
            this.wsHub?.broadcastSyncEvent("hardware_command", {
              device_id: hwMatch.device_id,
              label: hwMatch.label,
              protocol: hwMatch.protocol,
              action,
              ...(value !== undefined ? { value } : {}),
              confirmed: true,
            }) ?? 0;
          return {
            status: wsDelivered > 0 ? "dispatched_to_hub_ws" : "hub_node_offline_or_passive",
            verified_executed: false,
            delivered: wsDelivered > 0,
            hardware_connected: wsDelivered > 0,
            bridge_executed: false,
            device_id: hwMatch.device_id,
            target_device: hwMatch.label,
            protocol: hwMatch.protocol,
            message:
              wsDelivered > 0
                ? `Broadcast '${action}' for '${hwMatch.label}' (${hwMatch.protocol}) to ${wsDelivered} active hub WebSocket listener(s); awaiting hardware ACK.`
                : `'${hwMatch.label}' (${hwMatch.protocol}) reported passive telemetry only and has no active WebSocket actuator listener connected, so no physical switch occurred.`,
          };
        }

        return {
          status: "offline",
          verified_executed: false,
          delivered: false,
          hardware_connected: false,
          bridge_executed: false,
          device_id: resolvedId,
          target_device: resolvedLabel,
          known_ws_devices: wsConnected.map((d) => ({ device_id: d.device_id, label: d.label })),
          known_hub_devices: hwStates.map((h) => ({ device_id: h.device_id, label: h.label, status: h.status })),
          message: `No live device or hub node matching '${targetRaw}' is currently connected to /ws/bridge or /api/hub/telemetry. Hardware command was not faked.`,
        };
      }
    );

    this.register(
      "heimdall_optin_status",
      "H.E.I.M.D.A.L.L. strictly opt-in personal device & home-cam status checker. Enforces per-device opt-in permission and permanently blocks external/third-party tracking.",
      {
        type: "object",
        properties: {
          action: {
            type: "string",
            description: "list | check | grant_optin | revoke_optin",
          },
          device_id: { type: "string" },
          target: { type: "string" },
          label: { type: "string" },
          kind: { type: "string" },
          per_device_consent: { type: "boolean" },
        },
        required: [],
      },
      (args) => {
        const action = String(args.action || (args.device_id || args.target ? "check" : "list")).toLowerCase();
        if (action === "grant_optin" || action === "revoke_optin") {
          if (isPublicDemo()) {
            return {
              status: "error",
              message: "Opt-in changes are disabled in Public Demo mode.",
            };
          }
          return this.mindscape.setHeimdallDeviceOptIn({
            device_id: String(args.device_id || ""),
            opted_in: action === "grant_optin",
            label: args.label ? String(args.label) : undefined,
            kind: args.kind
              ? (String(args.kind) as "phone" | "laptop" | "home_cam" | "tablet")
              : undefined,
          });
        }
        if (action === "check") {
          if (args.per_device_consent && isPublicDemo()) {
            return {
              status: "error",
              message: "Opt-in mutations are disabled in Public Demo mode.",
            };
          }
          return this.mindscape.checkHeimdallDeviceStatus({
            device_id: args.device_id ? String(args.device_id) : undefined,
            target: args.target ? String(args.target) : undefined,
            per_device_consent: Boolean(args.per_device_consent),
          });
        }
        return this.mindscape.listHeimdallOptInDevices();
      }
    );

    this.register(
      "send_device_command",
      "Send an authorized cross-device command (camera_on, camera_off, lock, find_ring, mute, show) to one of the owner's bound devices over WebSocket. Requires explicit confirmation for camera/lock; never fakes execution if offline.",
      {
        type: "object",
        properties: {
          target_device: {
            type: "string",
            description: "Target device name, platform, or device_id (e.g. 'PC', 'Phone', 'Tablet', 'Watch', 'Mac', 'Android', 'iOS').",
          },
          command: {
            type: "string",
            description: "camera_on | camera_off | lock | find_ring | mute | show",
          },
          payload_text: {
            type: "string",
            description: "Optional text or message for 'show' command.",
          },
          confirmed: {
            type: "boolean",
            description: "Explicit owner permission confirmation (required for camera_on, camera_off, lock).",
          },
          owner_id: {
            type: "string",
            description: "Optional owner identifier used to isolate device routing.",
          },
        },
        required: ["target_device", "command"],
      },
      async (args) => {
        if (isPublicDemo()) {
          return {
            status: "error",
            delivered: false,
            message: "Cross-device commands are disabled in Public Demo mode.",
          };
        }
        const rawTarget = String(args.target_device || args.device || "").trim() || "PC";
        const cmd = String(args.command || args.action || "").trim().toLowerCase();
        const confirmed = Boolean(args.confirmed);
        const ownerId = args.owner_id ? String(args.owner_id).trim() : undefined;
        const rawPayload = args.payload_text || args.message;
        const payloadText = rawPayload ? String(rawPayload).slice(0, 500) : undefined;

        const formatTargetLabel = (t: string): string => {
          const low = t.toLowerCase();
          if (low === "pc" || low === "windows" || low === "desktop") return "PC";
          if (low === "phone" || low === "mobile") return "Phone";
          if (low === "tablet" || low === "ipad") return "Tablet";
          if (low === "watch") return "Watch";
          if (low === "mac") return "Mac";
          if (low === "android") return "Android";
          if (low === "ios" || low === "iphone") return "iPhone";
          return t.charAt(0).toUpperCase() + t.slice(1);
        };

        const humanVerb: Record<string, string> = {
          camera_on: "turn on camera on",
          camera_off: "turn off camera on",
          lock: "lock",
          find_ring: "ring",
          mute: "mute",
          show: "display content on",
        };
        const verb = humanVerb[cmd] || cmd;
        const displayDevice = formatTargetLabel(rawTarget);

        if ((cmd === "camera_on" || cmd === "camera_off" || cmd === "lock") && !confirmed) {
          return {
            status: "confirmation_required",
            delivered: false,
            requires_confirmation: true,
            target_device: displayDevice,
            command: cmd,
            message: `Permission confirmation required before running '${cmd}' on your ${displayDevice}. Reply 'confirm' to authorize.`,
          };
        }

        const boundDevices = this.mongoPersistence?.listDevices() || [];
        const scopedBoundDevices = ownerId
          ? boundDevices.filter((d) => !d.account_id || d.account_id === "owner_primary" || d.account_id === ownerId)
          : boundDevices;
        const resolvedWs = this.wsHub?.findTargetDevice(rawTarget, ownerId) || null;
        if (!this.wsHub || !resolvedWs) {
          return {
            status: "offline",
            verified_executed: false,
            delivered: false,
            target_device: displayDevice,
            command: cmd,
            known_bound_devices: scopedBoundDevices.map((d) => ({
              device_id: d.device_id,
              platform: d.platform,
              label: d.label,
              online: d.online,
            })),
            message: `${displayDevice} offline, Sir. I did not ${verb} it.`,
          };
        }

        const wsResult = await this.wsHub.sendCommand({
          device_id: resolvedWs.device_id,
          ...(ownerId ? { owner_id: ownerId } : {}),
          action: cmd,
          params: payloadText ? { payload_text: payloadText } : undefined,
          timeoutMs: 2500,
        });

        if (!wsResult) {
          return {
            status: "offline",
            verified_executed: false,
            delivered: false,
            target_device: displayDevice,
            command: cmd,
            message: `${displayDevice} offline, Sir. I did not ${verb} it.`,
          };
        }

        if (!wsResult.ok) {
          return {
            status: wsResult.dispatch_mode === "permission_denied" ? "permission_denied" : "offline",
            verified_executed: false,
            delivered: false,
            device_id: wsResult.device_id,
            target_device: displayDevice,
            command: cmd,
            dispatch_mode: wsResult.dispatch_mode,
            message:
              wsResult.dispatch_mode === "permission_denied"
                ? wsResult.message
                : `${displayDevice} offline, Sir. I did not ${verb} it.`,
          };
        }

        return {
          status: "success",
          verified_executed: true,
          delivered: true,
          executed: true,
          device_id: wsResult.device_id,
          target_device: displayDevice,
          command: cmd,
          dispatch_mode: wsResult.dispatch_mode,
          message: wsResult.message || `Command '${cmd}' executed on ${displayDevice}.`,
          data: wsResult.data,
        };
      }
    );

    this.register(
      "karen_build_matrix",
      "K.A.R.E.N. 576-combo hardware/CAD build matrix (4 materials x 4 frames x 3 power systems x 4 environments x 3 finishes = 576 combinations).",
      {
        type: "object",
        properties: {
          filter: { type: "string", description: "Optional keyword filter (e.g. 'Aluminum', 'Solar', 'Port Harcourt')." },
          limit: { type: "number" },
          offset: { type: "number" },
        },
        required: [],
      },
      (args) =>
        this.mindscape.generateKarenBuildMatrix({
          filter: args.filter ? String(args.filter) : undefined,
          limit: args.limit !== undefined ? Number(args.limit) : 8,
          offset: args.offset !== undefined ? Number(args.offset) : 0,
        })
    );

    this.register(
      "tempad_timeline_status",
      "T.E.M.P.A.D. timeline status: inspects SQLite backup snapshots (/data/backups, 7-snapshot retention) and diffs current state counts.",
      {
        type: "object",
        properties: {
          backup_dir: { type: "string", description: "Optional relative backup directory (default: data/backups)." },
        },
        required: [],
      },
      (args) => {
        const relDir = String(args.backup_dir || "data/backups").replace(/^\/+/, "");
        const resolvedDir = path.resolve(process.cwd(), relDir.includes("..") ? "data/backups" : relDir);
        let backups: Array<{ name: string; sizeBytes: number; mtimeIso: string }> = [];
        if (fs.existsSync(resolvedDir)) {
          backups = fs
            .readdirSync(resolvedDir)
            .filter((f) => /\.(?:db|sqlite|gz|bak)$/i.test(f))
            .map((name) => {
              const st = fs.statSync(path.join(resolvedDir, name));
              return { name, sizeBytes: st.size, mtimeIso: st.mtime.toISOString() };
            })
            .sort((a, b) => b.mtimeIso.localeCompare(a.mtimeIso))
            .slice(0, 7);
        }
        return {
          status: "success",
          retention_cap: 7,
          backup_dir: relDir,
          backups_found: backups.length,
          backups,
          active_state: {
            memories: this.memoryStore.listMemories().length,
            tasks: this.taskStore.listTasks().length,
            reminders: this.mindscape.reminderStore.listReminders().length,
            snapshots: this.mindscape.listSnapshots().length,
          },
        };
      }
    );

    this.register(
      "worldmind_analyze_tradeoffs",
      "W.O.R.L.D.M.I.N.D. quantitative multi-variable scoring and safe engineering formula evaluator.",
      {
        type: "object",
        properties: {
          expression: { type: "string", description: "Optional mathematical expression to evaluate." },
          options: {
            type: "array",
            description: "Candidate options with numeric criteria scores (0-10).",
            items: { type: "object" },
          },
          weights: { type: "object", description: "Criterion weights mapping." },
        },
        required: [],
      },
      (args) => {
        const exprResult =
          typeof args.expression === "string" && args.expression.trim()
            ? safeMathEvaluate(args.expression.trim())
            : null;
        const opts = Array.isArray(args.options)
          ? (args.options as Array<Record<string, unknown>>).slice(0, 10)
          : [];
        const weights =
          args.weights && typeof args.weights === "object"
            ? (args.weights as Record<string, number>)
            : {};

        const scored = opts
          .map((opt, idx) => {
            const label = String(opt.name || opt.label || `Option ${idx + 1}`);
            let total = 0;
            let totalWeight = 0;
            for (const [k, rawVal] of Object.entries(opt)) {
              if (k === "name" || k === "label" || typeof rawVal !== "number" || !Number.isFinite(rawVal)) {
                continue;
              }
              const w = Number.isFinite(Number(weights[k])) ? Number(weights[k]) : 1;
              total += rawVal * w;
              totalWeight += Math.abs(w);
            }
            const normalized = totalWeight > 0 ? Number((total / totalWeight).toFixed(3)) : Number(total.toFixed(3));
            return { label, score: normalized, rawTotal: Number(total.toFixed(3)) };
          })
          .sort((a, b) => b.score - a.score);

        return {
          status: "success",
          formula_evaluation: exprResult,
          ranked_options: scored,
          top_recommendation: scored[0]?.label || null,
        };
      }
    );

    this.register(
      "zola_log_forensics",
      "Z.O.L.A. safe bounded log forensics & pattern extraction over a workspace log file or supplied log snippet.",
      {
        type: "object",
        properties: {
          filename: { type: "string", description: "Optional workspace file path to inspect." },
          log_text: { type: "string", description: "Optional bounded raw log snippet (max 12000 chars)." },
          keyword: { type: "string", description: "Optional literal filter term." },
        },
        required: [],
      },
      async (args) => {
        let text = typeof args.log_text === "string" ? args.log_text.slice(0, 12000) : "";
        let source = "inline_snippet";
        if (!text && typeof args.filename === "string" && args.filename.trim()) {
          const readArgs = { filename: args.filename.trim() };
          const readRes = (this.guardedSubExecutor
            ? await this.guardedSubExecutor("read_file", readArgs)
            : this.activeGuestMode && !ToolRegistry.GUEST_ALLOWED_TOOLS.has("read_file")
              ? { error: "Guest Mode restricts file reading." }
              : this.fileManager.readFileSmart(readArgs.filename, 60)) as {
            content?: string;
            error?: string;
            blocked?: boolean;
            message?: string;
          };
          if (readRes.blocked) {
            return { status: "blocked", error: readRes.message || "Blocked by guard/allowlist." };
          }
          if (readRes.error) {
            return { status: "error", error: readRes.error };
          }
          text = String(readRes.content || "").slice(0, 12000);
          source = args.filename.trim();
        }
        const lines = text.split(/\r?\n/).slice(0, 400);
        const keyword = typeof args.keyword === "string" ? args.keyword.trim().toLowerCase() : "";
        const errorLines: Array<{ line: number; text: string }> = [];
        const warnLines: Array<{ line: number; text: string }> = [];
        const keywordHits: Array<{ line: number; text: string }> = [];
        const secretIndicators = /(?:sk-[a-z0-9]{16,}|AIza[0-9A-Za-z\-_]{20,}|ghp_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/;
        let potentialSecretLines = 0;

        lines.forEach((line, idx) => {
          const low = line.toLowerCase();
          if (/\b(?:error|exception|fatal|panic|uncaught|failed|econnrefused|enoent)\b/.test(low)) {
            if (errorLines.length < 15) errorLines.push({ line: idx + 1, text: line.slice(0, 200) });
          } else if (/\b(?:warn|warning|retry|timeout|degraded)\b/.test(low)) {
            if (warnLines.length < 10) warnLines.push({ line: idx + 1, text: line.slice(0, 200) });
          }
          if (keyword && low.includes(keyword) && keywordHits.length < 15) {
            keywordHits.push({ line: idx + 1, text: line.slice(0, 200) });
          }
          if (secretIndicators.test(line)) {
            potentialSecretLines++;
          }
        });

        return {
          status: "success",
          source,
          lines_scanned: lines.length,
          error_count: errorLines.length,
          warn_count: warnLines.length,
          potential_secret_exposures: potentialSecretLines,
          error_samples: errorLines,
          warn_samples: warnLines,
          ...(keyword ? { keyword, keyword_hits: keywordHits } : {}),
        };
      }
    );

    this.register(
      "aida_translate_or_ocr_summary",
      "A.I.D.A. read-only structural inspection of bounded text/documents inside isolated sandbox boundaries.",
      {
        type: "object",
        properties: {
          text: { type: "string", description: "Bounded text to analyze (max 8000 chars)." },
          target_language: { type: "string", description: "Requested target language if translating." },
        },
        required: ["text"],
      },
      (args) => {
        const raw = String(args.text || "").slice(0, 8000);
        const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
        const wordCount = raw.trim() ? raw.trim().split(/\s+/).length : 0;
        return {
          status: "success",
          char_count: raw.length,
          word_count: wordCount,
          non_empty_lines: lines.length,
          target_language: args.target_language ? String(args.target_language) : "auto",
          excerpt_lines: lines.slice(0, 8).map((l) => l.slice(0, 180)),
        };
      }
    );

    this.register(
      "update_user_profile",
      "Update the authenticated user's permanent personal identity profile (display_name, gender, dob, home_city, phone, email, health_notes, preferences). Detects conflicts (e.g., stored gender vs incoming) and asks which to keep unless confirm_overwrite=true.",
      {
        type: "object",
        properties: {
          display_name: { type: "string" },
          gender: { type: "string" },
          dob: { type: "string", description: "Date of birth in YYYY-MM-DD format." },
          home_city: { type: "string" },
          phone: { type: "string" },
          email: { type: "string" },
          health_notes: { type: "string" },
          preferences: { type: "object" },
          confirm_overwrite: { type: "boolean", description: "Set true only after user confirms replacing a conflicting existing profile value." },
        },
      },
      (args) => {
        if (!this.coreMemory) {
          return { status: "error", message: "CoreBrainMemory is not attached." };
        }
        const uid =
          (args.user_id ? String(args.user_id) : "") ||
          this.activeContextUserId ||
          "";
        if (!uid) {
          return {
            status: "needs_account",
            message: "No permanent user account is active yet. Sign in or create your account first.",
          };
        }
        const existing = this.coreMemory.getUserProfile(uid);
        if (args.gender !== undefined && existing?.gender?.trim()) {
          const prevNorm = existing.gender.trim().toLowerCase().replace(/[^a-z-]/g, "");
          const nextRaw = String(args.gender).trim();
          const nextNorm = nextRaw.toLowerCase().replace(/[^a-z-]/g, "");
          const semanticMatch =
            prevNorm === nextNorm ||
            (prevNorm === "bigender" && nextNorm === "bi-gender") ||
            (prevNorm === "bi-gender" && nextNorm === "bigender");
          if (nextNorm && !semanticMatch && args.confirm_overwrite !== true) {
            return {
              status: "conflict",
              conflict: true,
              field: "gender",
              existing_value: existing.gender,
              proposed_value: nextRaw,
              profile: existing,
              message: `Profile conflict: your saved gender is '${existing.gender}', while the new value is '${nextRaw}'. Which one should I keep?`,
            };
          }
        }
        const sanitizedPatch: Record<string, unknown> = {};
        if (args.display_name !== undefined) {
          const v = validateCanonicalFact("operator_name", String(args.display_name));
          if (!v.ok) {
            return { status: "rejected_by_memory_gate", reason: v.reason, message: `Invalid display_name (${v.reason}).` };
          }
          sanitizedPatch.display_name = v.normalizedValue;
        }
        if (args.gender !== undefined) {
          const v = validateCanonicalFact("operator_gender", String(args.gender));
          if (!v.ok) {
            return { status: "rejected_by_memory_gate", reason: v.reason, message: `Invalid gender (${v.reason}).` };
          }
          sanitizedPatch.gender = v.normalizedValue;
        }
        if (args.dob !== undefined) {
          if (args.dob) {
            const v = validateCanonicalFact("operator_dob", String(args.dob));
            if (!v.ok || !/^\d{4}-\d{2}-\d{2}$/.test(v.normalizedValue)) {
              return { status: "rejected_by_memory_gate", reason: v.reason || "invalid_dob_format", message: "Invalid dob format (expected YYYY-MM-DD)." };
            }
            sanitizedPatch.dob = v.normalizedValue;
          } else {
            sanitizedPatch.dob = null;
          }
        }
        if (args.home_city !== undefined) {
          const v = validateCanonicalFact("home_city", String(args.home_city));
          if (!v.ok) {
            return { status: "rejected_by_memory_gate", reason: v.reason, message: `Invalid home_city (${v.reason}).` };
          }
          sanitizedPatch.home_city = v.normalizedValue;
        }
        if (args.phone !== undefined) {
          const rawPhone = String(args.phone).trim();
          if (rawPhone === "") {
            sanitizedPatch.phone = "";
          } else {
            const v = validateCanonicalFact("operator_phone", rawPhone);
            if (!v.ok) {
              return { status: "rejected_by_memory_gate", reason: v.reason, message: `Invalid phone (${v.reason}).` };
            }
            sanitizedPatch.phone = v.normalizedValue;
          }
        }
        if (args.email !== undefined) {
          const rawEmail = String(args.email).trim();
          if (rawEmail === "") {
            sanitizedPatch.email = "";
          } else {
            const v = validateCanonicalFact("operator_email", rawEmail);
            if (!v.ok) {
              return { status: "rejected_by_memory_gate", reason: v.reason, message: `Invalid email (${v.reason}).` };
            }
            sanitizedPatch.email = v.normalizedValue;
          }
        }
        if (args.health_notes !== undefined) {
          const rawHealth = String(args.health_notes).trim();
          if (/^(?:none|no\s+allergies|n\/a)$/i.test(rawHealth)) {
            sanitizedPatch.health_notes = rawHealth;
          } else {
            const v = validateCanonicalFact("operator_health_notes", rawHealth);
            if (!v.ok) {
              return { status: "rejected_by_memory_gate", reason: v.reason, message: `Invalid health_notes (${v.reason}).` };
            }
            sanitizedPatch.health_notes = v.normalizedValue;
          }
        }
        if (args.preferences && typeof args.preferences === "object") {
          sanitizedPatch.preferences = args.preferences as Record<string, unknown>;
        }
        if (Object.keys(sanitizedPatch).length === 0) {
          return { status: "rejected_by_memory_gate", reason: "empty_patch", message: "No valid profile fields provided." };
        }
        const updated = this.coreMemory.updateUserProfile(uid, sanitizedPatch as {
          display_name?: string;
          gender?: string;
          dob?: string | null;
          home_city?: string;
          phone?: string;
          email?: string;
          health_notes?: string;
          preferences?: Record<string, unknown>;
        });
        const scalarMirrors: Array<[string, string | null | undefined, string]> = [
          ["operator_name", updated.display_name, "identity"],
          ["operator_gender", updated.gender, "identity"],
          ["operator_dob", updated.dob, "identity"],
          ["home_city", updated.home_city, "fact"],
          ["operator_phone", updated.phone, "identity"],
          ["operator_email", updated.email, "identity"],
        ];
        for (const [mKey, mVal, mCat] of scalarMirrors) {
          if (mVal && String(mVal).trim()) {
            const cleanM = String(mVal).trim();
            this.memoryStore.saveMemory(mKey, cleanM, mCat);
            try {
              this.coreMemory.recordCoreMemory(uid, {
                key: mKey,
                value: cleanM,
                source_face: "update_user_profile",
              });
            } catch {
              // ignore non-fatal core memory mirror error
            }
          }
        }
        return {
          status: "success",
          profile: updated,
          saved_fields: Object.keys(sanitizedPatch),
          message: `Saved profile for ${updated.display_name || "user"} (name: ${updated.display_name || "—"}, gender: ${updated.gender || "—"}, city: ${updated.home_city || "—"}, phone: ${updated.phone || "—"}, email: ${updated.email || "—"}).`,
        };
      }
    );
  }
}
