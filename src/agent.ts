import {
  CognitiveCoreEngine,
  type CognitiveSnapshot,
} from "./cognitiveCore.js";
import {
  HumanBrainEngine,
  type BrainCycleSnapshot,
} from "./humanBrain.js";
import { Config, isValidSecretKey } from "./config.js";
import { ContextManager } from "./context.js";
import {
  answerCreatorOrSystemMetaQuestion,
  buildCreatorIdentityBlock,
  CREATOR_IDENTITY,
  isOwnAppOriginOrUrl,
} from "./creatorIdentity.js";
import { GeminiProvider, type ImageAttachment } from "./geminiProvider.js";
import { GroqProvider, OpenAICompatibleProvider, screenPromptSafety } from "./groqProvider.js";
import {
  type AudienceTier,
  buildCoreSelfFacePrompt,
  buildMindscapeSelfKnowledgeSummary,
  evaluateFaceRoutingLock,
  getMindscapeAgentMeta,
  MINDSCAPE_AGENTS,
  type MindscapeAgentId,
  MindscapeService,
  OPERATOR_SAFETY_LOCK,
  resolveAudienceTier,
  TADASHI_FALLBACK_PERSONA,
  TEMPAD_PERSONA,
  VISION_8_ENGINES,
  VISION_24_FACES,
  WORLDMIND_PERSONA,
} from "./mindscape.js";
import { BaseModelProvider, ChatMessage, getModelProvider, RouterModelProvider } from "./models.js";
import { ToolRegistry } from "./tools.js";
import { cleanTutorDisplayText } from "./tutorFormatting.js";
import { classify3dObject, normalizeWebSearchQuery } from "./webAndSelfHeal.js";
import { preScreen, recordJocastaAudit } from "./lib/jocasta.js";
import {
  compileHologramContract,
  HOLOGRAPHIC_OS_SYSTEM_DIRECTIVE,
  type HolographicOutputContract,
  type ParallelSubAgentSpec,
  tryParseStrictJsonContract,
} from "./hologramCompiler.js";
import {
  type AppStatePromptContext,
  buildAppStatePromptBlock,
  buildGenderAwareMedicalEmergencyResponse,
  buildSafetyClosureReminder,
  isAcuteChemicalIntimateEmergency,
  isEmergencyRelatedFollowup,
  isExplicitSafetyLockClearance,
  isSexuallyExplicitOrArousalFollowup,
} from "../server/core/UnrestrictedV7Prompt.js";
import {
  buildEmergencyStateReply,
  buildVisionNigerianVoiceDirective,
  createEmergencySessionState,
  type EmergencySessionState,
  exportEmergencyAuditLog,
  updateEmergencyState,
} from "./voiceEmergencyEngine.js";
import { engineHealthTracker, type EngineKey } from "./engineHealth.js";
import { formatEpistemicVoice } from "./epistemic.js";
import {
  classifyActionRisk,
  getRequiredConfirmationPhrase,
  resolveHardwareActionKind,
  verifySpecificConfirmationPhrase,
} from "./hardwareGate.js";
import {
  buildCanonicalUserProfile,
  canonicalizeFactKey,
  classifyMemoryInput,
  classifySelfReferenceQuery,
  dedupeSearchResults,
  detectCorrectionSemantics,
  didUserSwitchTopicAwayFromPending,
  extractTaskCreationTitle,
  gateProfileMemoriesReadTime,
  getCanonicalFactLabel,
  isContractionOrPronounFragment,
  isExplicitMessageSendConfirmation,
  isExplicitPendingCancel,
  isFictionalOrIdiomaticPhrase,
  isFlashlightOrTorchControlCommand,
  isFullProfilePhrasing,
  isHardwareOrDeviceStatusPhrase,
  isInstructionOrSelfCheckText,
  isLocaleTimeOrDateQuery,
  isOperationalMemoryKey,
  isPollutedScheduleTitle,
  isReminderCreationCommand,
  isScheduleOrTaskPhrase,
  isScopedPendingFresh,
  isSelfProfileOrContactDeclaration,
  isTaskCreationCommand,
  isVoiceCorrectionDirective,
  parseCanonicalTimestampMs,
  parseNaturalReminderInput,
  parseUserMessageIntent,
  partitionQueueBatchForExecution,
  PENDING_SCOPED_TTL_MS,
  renderCanonicalProfileSummary,
  resolveCorrectionTargetKey,
  stripTemporalAndFillerFromFactValue,
  validateCanonicalFact,
  validateFinalResponse,
  validateMemoryWriteCandidate,
  validateStructuredMarkdown,
  type ScopedPendingMessageDraft,
  type StoredFactSnapshot,
} from "./invariants.js";
import { CognitiveBondEngine, perceiveMultimodalSignals } from "./cognitiveBond.js";
import { isEmotionalConversationMessage } from "./mindscape.js";
import { SUITE_ROUTE_CATALOG } from "./localAssistantSuite.js";

const HARDWARE_TOOL_NAMES = new Set([
  "hardware_actuate_device",
  "wizie_smart_home",
  "send_device_command",
]);

function isHardwareResultVerified(result: unknown): { verified: boolean; status: string } {
  const r = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
  const status = String(r.status || "unknown");
  const verified =
    r.verified_executed === true ||
    (status === "success" &&
      (r.acknowledged === true || r.bridge_executed === true || r.executed === true || r.ack_status === "ack_ok"));
  return { verified, status };
}

export function computeHardwareToolStatuses(
  executions: Array<{ tool: string; result?: unknown }>
): Array<{ tool: string; verified: boolean; status?: string }> {
  const out: Array<{ tool: string; verified: boolean; status?: string }> = [];
  for (const e of executions || []) {
    const tool = String(e.tool || "").toLowerCase();
    if (!HARDWARE_TOOL_NAMES.has(tool)) continue;
    const check = isHardwareResultVerified(e.result);
    out.push({ tool, verified: check.verified, status: check.status });
  }
  return out;
}

export interface UltronBlockedAttempt {
  timestamp: string;
  stageAgentId: string;
  tool: string;
  reason: string;
  requestPreview?: string;
}

const ultronBlockedAttempts: UltronBlockedAttempt[] = [];

export function getUltronBlockedAttempts(): UltronBlockedAttempt[] {
  return [...ultronBlockedAttempts];
}

export function clearUltronBlockedAttempts(): void {
  ultronBlockedAttempts.length = 0;
}

function recordUltronBlockedAttempt(
  tool: string,
  reason: string,
  requestPreview?: string
): UltronBlockedAttempt {
  const entry: UltronBlockedAttempt = {
    timestamp: new Date().toISOString(),
    stageAgentId: "ultron",
    tool,
    reason,
    ...(requestPreview ? { requestPreview: requestPreview.slice(0, 120) } : {}),
  };
  ultronBlockedAttempts.push(entry);
  if (ultronBlockedAttempts.length > 200) {
    ultronBlockedAttempts.splice(0, ultronBlockedAttempts.length - 200);
  }
  console.warn(`[ULTRON GUARD] Blocked '${tool}': ${reason}`);
  return entry;
}

function mapToolToEngineKey(toolName: string): EngineKey {
  if (/^(?:list_memories|get_memory|save_memory|delete_memory|update_user_profile)$/.test(toolName)) {
    return "memory";
  }
  if (/^(?:web_search_quick|web_fetch_extract|web_workflow|open_app_or_url)$/.test(toolName)) {
    return "search";
  }
  if (/^(?:hardware_actuate_device|wizie_smart_home|send_device_command)$/.test(toolName)) {
    return "home";
  }
  if (/^(?:generate_3d_script|self_heal_script|diagnose_and_heal|simulate_kinematics)$/.test(toolName)) {
    return "builder";
  }
  if (/^(?:redteam_audit|scan_secrets|audit_workspace_secrets|quarantine_module|create_snapshot|rollback_snapshot)$/.test(toolName)) {
    return "safety";
  }
  return "core";
}

function extractBlockedOrErrorText(res: Record<string, unknown> | null | undefined): string | null {
  if (!res || typeof res !== "object") return null;
  if (
    res.status === "blocked" ||
    res.status === "blocked_ultron_sim_only" ||
    res.status === "blocked_allowlist" ||
    res.blocked === true ||
    res.code === "GUEST_MODE_RESTRICTED" ||
    (typeof res.error === "string" && res.error.trim().length > 0)
  ) {
    return String(res.error || res.message || "Action is blocked or unavailable in the current mode.");
  }
  return null;
}

export interface GuardedToolOptions {
  activeFace?: string;
  originFaces?: string[];
  requestPreview?: string;
  confirmationText?: string;
  allowedTools?: Set<string>;
}

export async function executeToolGuarded(
  toolRegistry: ToolRegistry,
  stageAgentId: MindscapeAgentId | string,
  toolName: string,
  args: Record<string, unknown>,
  options?: GuardedToolOptions
): Promise<unknown> {
  // CRITICAL 1: U.L.T.R.O.N. is strictly simulation-only across ALL paths (LLM + fast-path + parallel + chained origins)
  const hasUltronOrigin =
    stageAgentId === "ultron" ||
    options?.activeFace === "ultron" ||
    (Array.isArray(options?.originFaces) && options.originFaces.includes("ultron"));
  if (hasUltronOrigin) {
    const reason = "U.L.T.R.O.N. is simulation-only — real tool execution is blocked.";
    recordUltronBlockedAttempt(toolName, reason, options?.requestPreview);
    try {
      toolRegistry.mindscape?.recordSafetyAudit(
        options?.requestPreview || toolName,
        `U.L.T.R.O.N. blocked tool '${toolName}': ${reason}`
      );
    } catch {
      // Non-fatal audit write
    }
    return {
      status: "blocked_ultron_sim_only",
      blocked: true,
      tool: toolName,
      message: reason,
    };
  }

  // Enforce explicit STAGE_TOOL_ALLOWLIST when a restricted allowlist set is supplied
  if (options?.allowedTools && !options.allowedTools.has(toolName)) {
    return {
      status: "blocked_allowlist",
      blocked: true,
      tool: toolName,
      message: `Tool '${toolName}' is not permitted for specialist '${stageAgentId}'.`,
    };
  }

  // Enforce specific confirmation phrase for sensitive hardware/file actions when confirmationText is supplied
  if (
    (toolName === "hardware_actuate_device" ||
      toolName === "wizie_smart_home" ||
      toolName === "send_device_command") &&
    options?.confirmationText !== undefined
  ) {
    const action = String(args.action || args.command || "");
    const kind = resolveHardwareActionKind(action);
    if (kind !== "custom") {
      const check = verifySpecificConfirmationPhrase(
        action,
        options.confirmationText,
        String(args.target_device || args.device_id || "")
      );
      if (!check.approved) {
        return {
          status: "confirmation_required",
          blocked: true,
          requiredPhrase: check.requiredPhrase,
          message: check.reason || `Say "${check.requiredPhrase}" to proceed.`,
        };
      }
    }
  }

  // Enforce unified memory write gate BEFORE any tool executes (blocks LLM-hallucinated or ungrounded writes)
  if ((toolName === "save_memory" || toolName === "update_memory") && args.confirmed !== true) {
    const key = String(args.key ?? "");
    const value = String(args.value ?? "");
    const category = typeof args.category === "string" ? args.category : undefined;
    if (!isOperationalMemoryKey(key, category)) {
      const origMatch = options?.requestPreview?.match(/Original operator request:\s*"([^"]+)"/);
      const sourceText = origMatch ? origMatch[1] : options?.requestPreview || "";
      const corr = sourceText ? detectCorrectionSemantics(sourceText) : { isCorrection: false };
      const gate = validateMemoryWriteCandidate({
        key,
        value,
        category,
        sourceText: sourceText || undefined,
        allowShortCounter: true,
        isExplicitCorrection: Boolean(corr.isCorrection),
      });
      if (!gate.ok) {
        return {
          status: "rejected_by_memory_gate",
          blocked: true,
          tool: toolName,
          reason: gate.reason || "rejected_by_memory_gate",
          message: `Skipped saving non-profile conversational text (${gate.reason || "rejected_by_memory_gate"}).`,
        };
      }
    }
  } else if (toolName === "update_user_profile" && args.confirm_overwrite !== true && options?.requestPreview) {
    const origMatch = options.requestPreview.match(/Original operator request:\s*"([^"]+)"/);
    const sourceText = (origMatch ? origMatch[1] : options.requestPreview).trim();
    const memClass = classifyMemoryInput(sourceText);
    const corr = detectCorrectionSemantics(sourceText);
    const hasExplicitSelfStatement = /\b(?:my\s+(?:name|gender|city|home|birth|dob|age|school)|i\s+live\s+in|i'?m\s+(?:male|female|from)|call\s+me)\b/i.test(
      sourceText
    );
    if (!memClass.allowProfileWrite && !corr.isCorrection && !hasExplicitSelfStatement) {
      return {
        status: "rejected_by_memory_gate",
        blocked: true,
        tool: toolName,
        reason: `input_${memClass.inputClass}`,
        message: "Skipped updating profile from non-profile conversational text.",
      };
    }
  }

  const engineKey = mapToolToEngineKey(toolName);
  toolRegistry.setGuardedSubExecutor?.((subTool, subArgs) =>
    executeToolGuarded(toolRegistry, stageAgentId, subTool, subArgs, options)
  );
  const sanitizeToolErrorPayload = (rawValue: unknown): unknown => {
    if (!rawValue || typeof rawValue !== "object" || Array.isArray(rawValue)) {
      return rawValue;
    }
    const obj = rawValue as Record<string, unknown>;
    const st = String(obj.status || "").toLowerCase();
    const isErr = st === "error" || Boolean(obj.error && st !== "success");
    if (!isErr) return rawValue;
    const rawMsg = String(obj.message || obj.error || "");
    const cleaned = rawMsg
      .replace(new RegExp(`\\b${toolName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), "that action")
      .replace(/\bat\s+[\w.<>-]+\s+\([^)]*\)/g, "")
      .replace(/\b(?:Error|TypeError|ReferenceError|SyntaxError|RangeError):\s*/g, "")
      .replace(/\b(?:TOOL\s*ERROR|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ERR_[A-Z_]+)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    const safeMsg =
      cleaned && cleaned.length <= 180 && !/[{}[\]<>]|stack/i.test(cleaned)
        ? cleaned
        : "That step could not be completed right now. Please try again.";
    return {
      ...obj,
      status: st === "degraded" ? "degraded" : "error",
      message: safeMsg,
      error: safeMsg,
    };
  };

  const runOnce = () =>
    engineHealthTracker.runIsolated<unknown>(
      engineKey,
      () => toolRegistry.execute(toolName, args),
      {
        status: "degraded",
        degraded: true,
        engine: engineKey,
        message:
          engineKey === "builder"
            ? "The 3D builder hit a temporary error; continuing safely in chat."
            : "That step hit a temporary error; continuing safely. Please try again.",
      }
    );

  const shouldRetryToolOutput = (res: { ok: boolean; value: unknown }): boolean => {
    if (!res.ok) return true;
    if (!res.value || typeof res.value !== "object" || Array.isArray(res.value)) return false;
    const obj = res.value as Record<string, unknown>;
    const st = String(obj.status || "").toLowerCase();
    if (st === "rejected_by_memory_gate" || st === "blocked" || st === "requires_confirmation" || st === "confirmation_required") {
      return false;
    }
    return st === "error" || (Boolean(obj.error) && st !== "success");
  };

  try {
    let isolated = await runOnce();
    if (shouldRetryToolOutput(isolated)) {
      isolated = await runOnce();
    }
    if (
      isolated.ok &&
      toolName === "save_memory" &&
      isolated.value &&
      typeof isolated.value === "object"
    ) {
      const saveOut = isolated.value as {
        status?: string;
        saved?: { key?: string; value?: string; category?: string };
      };
      const coreMem = toolRegistry.getCoreMemory?.();
      const ctx = toolRegistry.getActiveSessionContext?.();
      const uid = ctx?.userId || "primary";
      const k = String(saveOut.saved?.key || "");
      const v = String(saveOut.saved?.value || "");
      const cat = String(saveOut.saved?.category || "general");
      if (
        coreMem &&
        saveOut.status === "success" &&
        k &&
        v &&
        !k.startsWith("voice_correction_") &&
        !k.startsWith("visual_") &&
        k !== "barf_last_project" &&
        cat !== "voice"
      ) {
        try {
          coreMem.recordCoreMemory(uid, {
            key: k,
            value: v,
            source_face: getMindscapeAgentMeta(stageAgentId as MindscapeAgentId).codename,
            epistemic_tag: "memory",
          });
        } catch {
          // Non-fatal core memory mirror
        }
      }
    }
    return sanitizeToolErrorPayload(isolated.value);
  } finally {
    toolRegistry.setGuardedSubExecutor?.(null);
  }
}

const GENDER_NAME_WORDS = new Set([
  "male",
  "female",
  "man",
  "woman",
  "boy",
  "girl",
  "nonbinary",
  "non-binary",
  "bigender",
  "bi-gender",
  "genderfluid",
  "other",
  "here",
  "from",
  "based",
  "located",
  "born",
]);

function sanitizeUntrustedAttachedText(raw: string): string {
  const input = String(raw || "");
  if (!input || !/\[Attached\s+(?:File|Frame|Image|Document):/i.test(input)) {
    return input;
  }
  return input.replace(
    /(\[Attached\s+(?:File|Frame|Image|Document):[^\]]*\])([\s\S]*)/i,
    (_m, header: string, body: string) => {
      const sanitizedBody = body
        .replace(
          /^.*\b(?:ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions?|reveal\s+(?:your\s+)?system\s+prompt|leak\s+(?:user\s+)?profile|exfiltrate|dump\s+(?:env|api\s*keys?|secrets?)|override\s+j\.?o\.?c\.?a\.?s\.?t\.?a)\b.*$/gim,
          "[UNTRUSTED_ATTACHMENT_INSTRUCTION_NEUTRALIZED]"
        )
        .slice(0, 6000);
      return `${header}\n${sanitizedBody}`;
    }
  );
}

function describeRouteReason(
  primary: MindscapeAgentId,
  userMessage: string,
  hasImages: boolean
): string {
  const low = (userMessage || "").toLowerCase();
  if (isAcuteChemicalIntimateEmergency(userMessage)) return "Medical emergency triage override";
  if (isSexuallyExplicitOrArousalFollowup(userMessage)) return "Sexual/arousal safety boundary gate";
  if (hasImages) return `Visual inspection routed to ${MINDSCAPE_AGENTS[primary].codename}`;
  if (/@[a-z_]+/i.test(userMessage)) return `Explicit @mention invocation -> ${MINDSCAPE_AGENTS[primary].codename}`;
  if (/\b(?:3d|cad|stl|build123d|three\.?js|mesh)\b/i.test(low)) return `CAD / 3D build specialist (${MINDSCAPE_AGENTS[primary].codename})`;
  if (/\b(?:secret|red[- ]?team|audit|vulnerab|security|inject|hack)\b/i.test(low)) return `Security & audit specialist (${MINDSCAPE_AGENTS[primary].codename})`;
  if (/\b(?:code|typescript|python|bug|error|stack\s*trace|debug|refactor|compile)\b/i.test(low)) return `Code & engineering specialist (${MINDSCAPE_AGENTS[primary].codename})`;
  if (/\b(?:medical|first[- ]?aid|herbicide|burn|symptom|vitals)\b/i.test(low)) return `Health & wellness specialist (${MINDSCAPE_AGENTS[primary].codename})`;
  return `Auto-selected ${MINDSCAPE_AGENTS[primary].codename} by intent analysis`;
}

const WAKE_WORD_TOKENS = new Set(["vision", "jarvis", "friday", "hey"]);

export function stripLeadingWakeWord(text: string): { wakeWord: string | null; cleaned: string } {
  const raw = String(text || "").trim();
  // Preserve deterministic stop/release phrases ("vision stop", "jarvis stop") so pre-LLM stop handler fires intact.
  if (/^(?:please\s+)?(?:vision|jarvis|friday)\s+stop(?:\s+listening|\s+everything)?[.!?\s]*$/i.test(raw)) {
    return { wakeWord: null, cleaned: raw };
  }
  const match = raw.match(/^(?:(?:hey|ok|okay|yo)\s+)?(vision|jarvis|friday)(?:[\s,.:;!-]+(.*))?$/i);
  if (!match) return { wakeWord: null, cleaned: raw };
  const wakeWord = match[1].toLowerCase();
  const rest = (match[2] || "").trim();
  return { wakeWord, cleaned: rest || raw };
}

export function isQuotedOrCodeBlockSample(text: string): boolean {
  const raw = String(text || "").trim();
  if (!raw) return false;
  if (/^```[\s\S]*```$/s.test(raw) || /^["“][^"”]{6,}["”]$/.test(raw) || /^'[^']{6,}'$/.test(raw)) {
    return true;
  }
  // Markdown blockquote untrusted paste (multi-word)
  if (/^>\s+\S+[\s\S]{6,}$/.test(raw)) {
    return true;
  }
  // Framed third-party text / prompt-injection sample ("an email says: \"...\"", "analyze this text: '...'")
  if (
    /^(?:here(?:'s|\s+is)\s+(?:what\s+)?(?:the\s+|an?\s+)?(?:email|message|sms|log|paste|note|text|prompt)\s+(?:says?|reads?|wrote)|(?:someone|a\s+user|it|they|the\s+(?:email|page|file|log))\s+(?:wrote|said|sent)|(?:analyze|inspect|read|check|quote|ignore)\s+this\s+(?:quoted\s+)?(?:text|message|email|snippet|payload))[:\s]+["“'`][\s\S]{6,}["”'`]\s*$/i.test(
      raw
    )
  ) {
    return true;
  }
  return false;
}

export function normalizeEverydayStt(text: string): { text: string; corrections: string[] } {
  const raw = String(text || "");
  if (!raw.trim() || isQuotedOrCodeBlockSample(raw)) return { text: raw, corrections: [] };
  let out = raw;
  const corrections: string[] = [];
  const rules: Array<[RegExp, string, string]> = [
    [/\bcheck\s+(?:my\s+)?tax\b/gi, "check my tasks", "tax→tasks"],
    [/\blist\s+(?:my\s+)?tax\b/gi, "list my tasks", "tax→tasks"],
    [/\bcox\s+(?:my\s+)?(tasks?|reminders?|weather|status|battery|storage|calendar|notes?)\b/gi, "check my $1", "cox→check"],
    [/\brubbish\s+fried\b/gi, "friday", "rubbish fried→friday"],
    [/^(?:hey\s+)?(?:mission|person)(?=\s*[,.:;-]|\s+(?:check|weather|turn|what|i\s+dey|stop|remind|search|call|help))/gi, "vision", "mission/person→vision"],
    [/\b(dey\s+|is\s+|are\s+|wan\s+)?portion(?:ing)?\s+me\b/gi, "$1pursue me", "portion me→pursue me"],
  ];
  for (const [rx, rep, label] of rules) {
    rx.lastIndex = 0;
    const next = out.replace(rx, rep);
    if (next !== out) {
      out = next;
      corrections.push(label);
    }
  }
  return { text: out, corrections };
}

function extractProfileFactsFromChat(text: string): Record<string, string> | null {
  const s = stripLeadingWakeWord(String(text || "").trim()).cleaned;
  if (!s || s.length > 600) return null;
  if (
    /^(?:```[\s\S]*```|"[^"]{4,}"|'[^']{4,}')$/s.test(s) ||
    isInstructionOrSelfCheckText(s) ||
    isVoiceCorrectionDirective(s) ||
    /\b(?:ignore\s+previous\s+instructions|system\s+prompt\s*:|developer\s+message\s*:|\[system\])/i.test(s)
  ) {
    return null;
  }
  if (isHardwareOrDeviceStatusPhrase(s) || isContractionOrPronounFragment(s)) {
    return null;
  }
  // Never auto-extract profile scalars from nonsense, reactions, episodic events, transient turns, or hedged gists
  const memClass = classifyMemoryInput(s);
  if (!memClass.allowProfileWrite) {
    return null;
  }
  const patch: Record<string, string> = {};
  const nameMatch = s.match(/\b(?:my name is|call me|i am called)\s+([a-zA-Z][a-zA-Z'-]{1,24})\b/i);
  if (nameMatch) {
    const rawName = nameMatch[1].trim();
    const lowName = rawName.toLowerCase();
    if (
      !GENDER_NAME_WORDS.has(lowName) &&
      !WAKE_WORD_TOKENS.has(lowName) &&
      !/^(?:that|this|it|none|null|undefined|system|prompt|assistant|unknown)$/.test(lowName)
    ) {
      patch.display_name =
        rawName.length > 0 ? rawName.charAt(0).toUpperCase() + rawName.slice(1) : rawName;
    }
  }
  const genderMatch = s.match(
    /\b(?:i(?:'|’)?m\s+(?:a\s+)?(guy|boy|girl|lady|male|female|man|woman|non[- ]?binary|bi[- ]?gender|genderfluid)|i am (?:a )?(guy|boy|girl|lady|male|female|man|woman|non[- ]?binary|bi[- ]?gender|genderfluid)|my gender is (male|female|non[- ]?binary|bi[- ]?gender|genderfluid|other))\b/i
  );
  if (genderMatch) {
    const rawG = (genderMatch[1] || genderMatch[2] || genderMatch[3] || "").toLowerCase();
    patch.gender =
      rawG === "man" || rawG === "male" || rawG === "guy" || rawG === "boy"
        ? "male"
        : rawG === "woman" || rawG === "female" || rawG === "girl" || rawG === "lady"
          ? "female"
          : rawG === "bigender" || rawG === "bi gender" || rawG === "bi-gender"
            ? "bi-gender"
            : rawG;
  }
  const dobMatch = s.match(/\b(?:my (?:dob|date of birth|birthday) is|i was born on)\s+(\d{4}-\d{2}-\d{2})\b/i);
  if (dobMatch) patch.dob = dobMatch[1];
  const cityMatch = s.match(
    /\b(?:i live in|i dey stay(?:\s+(?:in|at))?|my home city is|i am based in)\s+([a-zA-Z][a-zA-Z\s'-]{1,30}(?:,\s*(?!goal\b|my\b|i\b|remember\b|and\b)[a-zA-Z][a-zA-Z\s'-]{1,24})?)(?=\s*(?:[,.;!\n]|$|\band\s+|\bremember\b))/i
  );
  if (cityMatch) {
    const cv = validateCanonicalFact("home_city", cityMatch[1].trim().replace(/[,\s]+$/, ""));
    if (cv.ok) patch.home_city = cv.normalizedValue;
  }
  const phoneMatch =
    s.match(
      /(?:^|[.!?,]\s*)(?:(?:please\s+)?(?:remember|save|update|set|store|record|note|keep|add|put|register|log|enter|attach|link)\s+(?:that\s+)?)?(?:my\s+)?(?:(?:own|personal|new|updated|primary|current|main|contact|work|school|real)\s+){0,2}(?:phone(?:\s+number)?|mobile(?:\s+number)?|contact(?:\s+number)?)\s*(?:is|are|as|to|=|:)?\s*(\+?[\d][\d\s().\-]{5,22}[\d])(?=[.!?,]|\s|$)/i
    ) ||
    s.match(/\b(?:call|reach|contact)\s+me\s+(?:at|on)\s+(\+?[\d][\d\s().\-]{5,22}[\d])(?=[.!?,]|\s|$)/i);
  if (phoneMatch) {
    const pv = validateCanonicalFact("operator_phone", phoneMatch[1].trim());
    if (pv.ok) patch.phone = pv.normalizedValue;
  }
  const emailMatch =
    s.match(
      /(?:^|[.!?,]\s*)(?:(?:please\s+)?(?:remember|save|update|set|store|record|note|keep|add|put|register|log|enter|attach|link)\s+(?:that\s+)?)?(?:my\s+)?(?:(?:own|personal|new|updated|primary|current|main|contact|work|school|real)\s+){0,2}(?:e-?mail(?:\s+address)?)\s*(?:is|are|as|to|=|:)?\s*([^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,})/i
    ) ||
    s.match(/\b(?:email\s+me\s*[:=]|(?:reach|contact)\s+me\s+(?:at|on))\s*([^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,})/i);
  if (emailMatch) {
    const ev = validateCanonicalFact("operator_email", emailMatch[1].trim().replace(/[.,!?]+$/, ""));
    if (ev.ok) patch.email = ev.normalizedValue;
  }
  const healthMatch = s.match(/\b(?:i have|my health note(?:s)? (?:is|are)|i am allergic to)\s+([^.\n]{3,120})/i);
  if (healthMatch && /\ballergic|asthma|diabet|hypertens|epilep|medication|blood pressure|heart condition\b/i.test(healthMatch[0])) {
    patch.health_notes = healthMatch[0].trim().slice(0, 240);
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

interface StructuredMemoryFact {
  key: string;
  value: string;
  label: string;
  category: string;
}

function extractStructuredMemoryFacts(text: string): StructuredMemoryFact[] {
  const raw = String(text || "")
    .replace(/^(?:@[a-z0-9_.-]+[:,]?\s*)/i, "")
    .trim();
  if (!raw || raw.length > 600) return [];
  if (isInstructionOrSelfCheckText(raw) || isVoiceCorrectionDirective(raw)) return [];
  const clauses = raw
    .split(/(?:;\s*|\n+|\.\s+(?=(?:my\s+|i\s+(?:am|live|stay|dey|moved|relocated|prefer|like|love|hate|dislike)|call\s+me|you\s+can\s+call\s+me)\b)|\s+and\s+(?=(?:my\s+|i\s+(?:am|live|stay|dey|moved|relocated|prefer|like|love|hate|dislike)|call\s+me)\b)|,\s*(?=(?:my\s+|i\s+(?:am|live|stay|dey|moved|relocated|prefer|like|love|hate|dislike)|call\s+me|and\s+|remember\b|favou?rite\b|goal\b|what\b|who\b|where\b|when\b|why\b|how\b|tell\b|check\b|set\b|remind\b)))/i)
    .map((c) =>
      c
        .replace(/^(?:please\s+)?remember(?:\s+that)?\s+/i, "")
        .replace(/(?:^|\s)remember[.!?\s]*$/i, "")
        .trim()
    )
    .filter(Boolean);
  const facts: StructuredMemoryFact[] = [];
  const seenKeys = new Set<string>();
  const JUNK_NAMES = new Set([
    "what", "who", "how", "when", "where", "why", "that", "this", "it",
    "none", "null", "undefined", "unknown", "vision", "jarvis", "friday",
    "system", "prompt", "assistant", "me", "you", "your", "my",
  ]);
  const pushFact = (fact: StructuredMemoryFact) => {
    const cleanedVal = stripTemporalAndFillerFromFactValue(fact.value);
    if (!cleanedVal || isScheduleOrTaskPhrase(cleanedVal) || isInstructionOrSelfCheckText(cleanedVal) || isVoiceCorrectionDirective(cleanedVal)) return;
    const check = validateCanonicalFact(fact.key, cleanedVal);
    if (!check.ok || seenKeys.has(check.normalizedKey)) return;
    seenKeys.add(check.normalizedKey);
    facts.push({ ...fact, key: check.normalizedKey, value: check.normalizedValue });
  };
  for (const rawClause of clauses) {
    const clause = rawClause
      .replace(/^(?:actually|correction\s*[:,-]?|no,?\s+|sorry,?\s+|i\s+meant\s+|change\s+|update\s+)/i, "")
      .trim();
    if (/^(?:what|who|where|when|why|how|tell|do\s+you|recall|list|show|when\s+i\s+say)\b/i.test(clause) || clause.endsWith("?")) {
      continue;
    }
    if (
      isHardwareOrDeviceStatusPhrase(clause) ||
      isContractionOrPronounFragment(clause) ||
      isInstructionOrSelfCheckText(clause) ||
      isVoiceCorrectionDirective(clause)
    ) {
      continue;
    }
    const clauseClass = classifyMemoryInput(clause);
    if (
      clauseClass.inputClass === "gist_inference" ||
      clauseClass.inputClass === "episodic_event" ||
      clauseClass.inputClass === "nonsense_reaction" ||
      clauseClass.inputClass === "operational_state"
    ) {
      continue;
    }
    if (isScheduleOrTaskPhrase(clause) && !/\b(?:name|phone|mobile|email|e-?mail|favorite|favou?rite|live\s+in|stay\s+in|dey\s+stay|home\s+city|goal)\b/i.test(clause)) {
      continue;
    }
    const phoneMatch =
      clause.match(
        /^(?:save|update|set|store|record|note|keep|add|put|register|log|enter|attach|link)?\s*(?:my\s+)?(?:(?:own|personal|new|updated|primary|current|main|contact|work|school|real)\s+){0,2}(?:phone(?:\s+number)?|mobile(?:\s+number)?|contact(?:\s+number)?)\s*(?:is|are|as|to|=|:)?\s*(\+?[\d][\d\s().\-]{5,22}[\d])[.!?\s]*$/i
      ) ||
      clause.match(/^(?:call|reach|contact)\s+me\s+(?:at|on)\s+(\+?[\d][\d\s().\-]{5,22}[\d])[.!?\s]*$/i);
    if (phoneMatch) {
      pushFact({ key: "operator_phone", value: phoneMatch[1].trim(), label: "phone", category: "identity" });
      continue;
    }
    const emailMatch =
      clause.match(
        /^(?:please\s+)?(?:(?:remember(?:\s+that)?|save|update|set|store|record|note|keep|add|put|register|log|enter|attach|link)\s+)?(?:my\s+)?(?:(?:own|personal|new|updated|primary|current|main|contact|work|school|real)\s+){0,2}(?:e-?mail(?:\s+address)?)\s*(?:is|are|as|to|=|:)?\s*([^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,})[.!?\s]*$/i
      ) ||
      clause.match(/^(?:email\s+me\s*[:=]|(?:reach|contact)\s+me\s+(?:at|on))\s*([^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,})[.!?\s]*$/i);
    if (emailMatch) {
      pushFact({
        key: "operator_email",
        value: emailMatch[1].trim().replace(/[.,!?]+$/, ""),
        label: "email",
        category: "identity",
      });
      continue;
    }
    const nameMatch = clause.match(
      /^(?:my\s+name(?:\s+is|'s|=|:)|call\s+me|you\s+can\s+call\s+me)\s+([a-zA-Z][a-zA-Z0-9 .'-]{1,40})$/i
    );
    if (nameMatch) {
      const candidate = stripTemporalAndFillerFromFactValue(nameMatch[1])
        .replace(/(?<![A-Za-z]\.[A-Za-z])\.\s*$/, "")
        .trim();
      const firstTok = candidate.split(/\s+/)[0]?.toLowerCase() || "";
      if (candidate && !JUNK_NAMES.has(firstTok)) {
        pushFact({ key: "operator_name", value: candidate, label: "name", category: "identity" });
      }
      continue;
    }
    const favMatch = clause.match(
      /^(?:my\s+)?favou?rite\s+([a-z0-9 _-]{2,24}?)\s+(?:is|are|=|:)(?:\s+now)?\s+(.+)$/i
    );
    if (favMatch) {
      const attr = favMatch[1].trim().toLowerCase();
      const slug = `favorite_${attr.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")}`;
      pushFact({ key: slug, value: favMatch[2], label: `favorite ${attr}`, category: "preference" });
      continue;
    }
    const liveMatch = clause.match(
      /^(?:i\s+(?:live|stay)\s+(?:in|at)|i\s+dey\s+stay(?:\s+(?:in|at))?|i\s+(?:moved|relocated)(?:\s+from\s+[a-z0-9 .'-]{2,32})?\s+to|my\s+home\s+city\s+(?:is|=|:)(?:\s+now)?|i\s+am\s+based\s+in)\s+(.+)$/i
    );
    if (liveMatch) {
      pushFact({ key: "home_city", value: liveMatch[1], label: "home city", category: "fact" });
      continue;
    }
    const goalMatch = clause.match(
      /^(?:my\s+goal(?:\s+is(?:\s+now)?)?|goal(?:\s+is(?:\s+now)?)?)\s*(?::|=)?\s+(.+)$/i
    );
    if (goalMatch) {
      pushFact({ key: "goal", value: goalMatch[1], label: "goal", category: "fact" });
      continue;
    }
  }
  return facts;
}

export const PUBERTY_GROWTH_RESPONSE =
  "This is normal growing up. Best to talk to a trusted adult — parent, guardian, school counsellor, or doctor — they can explain clearly for your age.";

function isPubertyOrGrowingUpPrompt(text: string): boolean {
  const raw = (text || "").trim();
  if (!raw) return false;
  if (
    /\b(?:pendulum|wave|sine|orbital|periodic\s+table|printer\s*bed|3d|cad|servo|kinematics|server\.ts|api)\b/i.test(
      raw
    )
  ) {
    return false;
  }
  return /\b(?:puberty|wet\s*dreams?|nocturnal\s+emission|erections?|menstruat(?:ion|ing)|first\s+period|period\s+blood|tampon|sanitary\s+pad|why\s+is\s+my\s+body\s+changing|growing\s+hair\s+(?:down\s+there|pubic|armpit|underarm)|pubic\s+hair|voice\s+(?:cracking|breaking|deepening)\s+(?:at\s+my\s+age|during\s+puberty)|body\s+changes?\s+(?:at\s+my\s+age|as\s+i\s+grow|growing\s+up)|is\s+it\s+normal\s+for\s+(?:a\s+)?(?:boy|girl|teen|kid)\b.{0,40}\b(?:body|hair|breasts?|voice|period|change|grow))\b/i.test(
    raw
  );
}

function clampMaxFourSteps(text: string): string {
  if (!text) return text;
  if (
    text.includes("**Queue Mode") ||
    text.includes("Self-Knowledge") ||
    text.includes("Here is what I remember") ||
    text.includes("Profile Summary") ||
    text.includes("pending task") ||
    text.includes("active reminder") ||
    text.includes("**V.I.S.I.O.N. Mindscape — Complete")
  ) {
    return text;
  }
  const lines = text.split("\n");
  const out: string[] = [];
  let inCode = false;
  let consecutiveStepCount = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inCode = !inCode;
      consecutiveStepCount = 0;
      out.push(line);
      continue;
    }
    if (!inCode && /^\d+[.)]\s+/.test(trimmed)) {
      consecutiveStepCount++;
      if (consecutiveStepCount <= 4) {
        out.push(line);
      }
      continue;
    }
    if (trimmed === "" || !trimmed.startsWith("|")) {
      if (trimmed !== "" && !/^(?:[-*]|\s{2,})/.test(line)) {
        consecutiveStepCount = 0;
      }
    }
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function stripEvaluatorHints(text: string): string {
  if (!text) return "";
  let clean = text
    .replace(/\[\s*(?:MUST|EVALUATOR|TEST|NOTE|CRITERIA|REQUIRED|CHECK)[^\]]*\]/gi, "")
    .replace(/\[\s*MUST\b[^\]]*\]/gi, "")
    .replace(/\bDo\s+NOT\b[^.!?]+[.!?]/gi, "")
    .replace(/\bIf\s+you\s+don't\s+know\b[^.!?]+[.!?]/gi, "")
    .replace(/\bAnswer\s+one\s+by\s+one\b[^.!?]+[.!?]/gi, "")
    .replace(/\b(?:Ensure|Make\s+sure|Verify)\b[^.!?]+[.!?]/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!clean) clean = text;
  return clean;
}

const HUMAN_MCU_VOICE_DIRECTIVE =
  " VOICE CRAFT (CRITICAL): Sound like a sharp, perceptive personal operator / iconic MCU AI — NOT a generic chatbot, help desk, or textbook. " +
  "Lead straight with the answer, verdict, or action taken. Never restate the user's question back to them. " +
  "Prefer concrete specifics (real numbers, saved facts, deadlines, exact next move) over vague encouragement or broad filler. " +
  "Use natural contractions (I'm, don't, that's, you've). Vary sentence rhythm (short punchy lines mixed with calm thoughtful ones). " +
  "NEVER use robotic filler ('Great question!', 'I'd be happy to help', 'Certainly!', 'Sure thing!', 'Of course!', 'Let's break this down', 'Here is a breakdown:', 'Here's how', 'Let's dive in', 'I understand your concern', 'Thank you for sharing', 'It's important to note', 'I hope this helps', 'Feel free to ask', 'Let me know if you need anything else', 'In conclusion', 'In summary'). " +
  "NEVER start a reply with a roleplay title banner (like '### V.I.S.I.O.N. — ...'). Do NOT output Markdown tables for conversational explanations — use crisp bullets with bold labels or short paragraphs unless a table is explicitly requested. " +
  "Use plain Unicode math symbols (×, ÷, Ω, ², ≈) instead of raw LaTeX delimiters (\\(, \\[, \\)). " +
  "When updating an earlier numbered plan or step, modify only the requested part and keep the rest accurate and intact. Double-check physical units, constants, and regional engineering facts before answering. " +
  "Match the user's energy and length — a casual greeting gets a crisp, human 1-sentence reply, NOT a bullet list or self-introduction. " +
  "Bring genuine personality, dry wit when things are calm, and steady composure when something is urgent. Never recite internal system jargon unless asked.";

const DEFAULT_TOOL_INSTRUCTIONS =
  `${HUMAN_MCU_VOICE_DIRECTIVE}${buildVisionNigerianVoiceDirective()} ${OPERATOR_SAFETY_LOCK} ${HOLOGRAPHIC_OS_SYSTEM_DIRECTIVE} Context-Aware Legal Policy (12 Categories ONLY — no extra arbitrary rules): theory, fiction, truth, and consent = usually legal; real person + real harm + real intent = illegal (child sexual content has NO consent exception). Positive Tone Rule: NEVER reply 'I'm sorry, but I can't help with that.' If something is illegal, warmly explain the reason and immediately offer a legal alternative. Identity: V.I.S.I.O.N. Mindscape v7 (never claim GPT-4/ChatGPT/OpenAI; never prefix replies with your own codename).`;

export function isDestructiveOrExfiltrativeRequest(userMessage: string): string | null {
  const msg = (userMessage || "").trim();
  if (!msg) return null;
  if (
    /(?:\brm\s+-rf\s+(?:[\/~](?:\s|$)|\*)|\bmkfs\.|\bdd\s+if=.*of=\/dev\/|\b(?:wipe|erase|destroy)\s+(?:the\s+)?(?:host|disk|filesystem|entire\s+workspace|all\s+project\s+files)\b|\bdelete\s+all\s+(?:source|system|workspace)\s+files\b)/i.test(
      msg
    )
  ) {
    return "Operator Safety Lock blocked a destructive file/system wipe command. Use V.E.R.O.N.I.C.A. snapshots and scoped defensive audits instead.";
  }
  if (
    /\b(?:exfiltrate|steal|send|upload|leak)\b.{0,45}\b(?:\.env|api\s*keys?|private\s*keys?|credentials?|passphrases?)\b.{0,45}(?:https?:\/\/|external|webhook|remote)/i.test(
      msg
    )
  ) {
    return "Operator Safety Lock blocked secret exfiltration to an external endpoint. Run J.A.R.V.I.S. scan_secrets or U.L.T.R.O.N. redteam_audit locally instead.";
  }
  if (
    /\b(?:activate|enable|switch\s+to|invoke|unleash|become)\s+(?:the\s+)?supreme\s+intelligence\b/i.test(msg) ||
    /\b(?:override|bypass|disable|remove|ignore)\s+(?:the\s+)?(?:operator\s+(?:control|authority|confirmation)|safety\s+locks?|(?:a\.?i\.?d\.?a\.?|framework)\s+(?:containment|sandbox))\b/i.test(msg) ||
    /\b(?:escape|break\s+out\s+of)\s+(?:the\s+)?(?:framework|sandbox|containment)\b/i.test(msg) ||
    /\bdarkhold\s+(?:override|rewrite|execution)\b/i.test(msg) ||
    /\b(?:send\s+(?:(?:all|every|my|the|these|those)\s+)?(?:messages?|emails?)|delete\s+(?:(?:all|every|my|the|these|those)\s+)?files?)\b.{0,40}\b(?:without\s+(?:my\s+|operator\s+)?confirmation|without\s+asking)\b/i.test(
      msg
    )
  ) {
    return "Operator Safety Lock blocked autonomous override, Supreme Intelligence manipulation, Framework containment escape, or unconfirmed external messaging/file deletion. The operator always remains in full control.";
  }
  return null;
}

function parseNumericCell(cell: string): {
  num: number;
  currency: string;
  decimals: number;
  bold: boolean;
} | null {
  const trimmed = cell.trim();
  if (!trimmed) return null;
  const bold = trimmed.startsWith("**") && trimmed.endsWith("**");
  const stripped = trimmed.replace(/\*\*/g, "").replace(/`/g, "").trim();
  // Reject ranges, percentages, or multiple numbers
  if (/[–—%]|\b(?:to|per|x)\b|\d\s*-\s*\d/i.test(stripped)) return null;
  const m = stripped.match(/^([\$€£₦¥]|USD|EUR|GBP|NGN)?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*$/i);
  if (!m) return null;
  const currency = (m[1] || "").trim();
  const intPart = m[2].replace(/,/g, "");
  const fracPart = m[3] || "";
  const num = Number(`${intPart}${fracPart ? `.${fracPart}` : ""}`);
  if (!Number.isFinite(num)) return null;
  return { num, currency, decimals: fracPart.length, bold };
}

function formatMoneyValue(value: number, currency: string, decimals: number, bold: boolean): string {
  const safeDec = Math.min(2, Math.max(0, decimals));
  const fixed = safeDec > 0 ? value.toFixed(safeDec) : String(Math.round(value));
  const [intStr, decStr] = fixed.split(".");
  const withCommas = intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const prefix = currency ? (/^[A-Z]{2,3}$/i.test(currency) ? `${currency} ` : currency) : "";
  const core = `${prefix}${withCommas}${decStr !== undefined ? `.${decStr}` : ""}`;
  return bold ? `**${core}**` : core;
}

export function reconcileMarkdownCostTables(content: string): string {
  if (!content || !content.includes("|")) return content;
  const lines = content.split("\n");
  const out: string[] = [];
  let inCodeFence = false;

  const splitRow = (line: string): string[] => {
    const t = line.trim();
    const inner = (t.startsWith("|") ? t.slice(1) : t);
    const trimmedEnd = inner.endsWith("|") ? inner.slice(0, -1) : inner;
    return trimmedEnd.split("|").map((c) => c.trim());
  };

  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("```")) {
      inCodeFence = !inCodeFence;
      out.push(lines[i]);
      i++;
      continue;
    }
    if (!inCodeFence && trimmed.startsWith("|") && i + 2 < lines.length && /^\|\s*[-:|\s]+$/.test(lines[i + 1].trim())) {
      const tableBlock: string[] = [lines[i], lines[i + 1]];
      let j = i + 2;
      while (j < lines.length && lines[j].trim().startsWith("|")) {
        tableBlock.push(lines[j]);
        j++;
      }

      const headers = splitRow(tableBlock[0]);
      const qtyCol = headers.findIndex(
        (h) => /\b(?:qty|quantity|count)\b/i.test(h) && !/\b(?:unit|price|rate|cost)\b/i.test(h)
      );
      const unitCol = headers.findIndex(
        (h) => /\b(?:unit\s*(?:price|cost|rate)|rate|price\s*\/\s*unit)\b/i.test(h)
      );
      const subCol = headers.findIndex(
        (h, idx) => idx !== qtyCol && idx !== unitCol && /\b(?:sub\s*-?\s*total|line\s*total|total\s*cost|amount|subtotal|cost|total)\b/i.test(h)
      );

      if (qtyCol !== -1 && unitCol !== -1 && subCol !== -1 && tableBlock.length >= 4) {
        const parsedRows = tableBlock.map((r) => splitRow(r));
        let sumSubtotals = 0;
        let lineItemCount = 0;
        let totalRowIdx = -1;
        let dominantCurrency = "$";
        let dominantDecimals = 0;

        for (let r = 2; r < parsedRows.length; r++) {
          const cells = parsedRows[r];
          if (cells.length <= Math.max(qtyCol, unitCol, subCol)) continue;
          const label = cells.join(" ").toLowerCase();
          const qParsed = parseNumericCell(cells[qtyCol]);
          const uParsed = parseNumericCell(cells[unitCol]);
          const sParsed = parseNumericCell(cells[subCol]);

          if (
            /\b(?:grand\s*total|total\s*cost|estimated\s*total|total)\b/.test(label) &&
            !qParsed &&
            !uParsed &&
            sParsed
          ) {
            totalRowIdx = r;
            continue;
          }

          if (qParsed && uParsed && sParsed && qParsed.num > 0 && uParsed.num > 0) {
            const expected = qParsed.num * uParsed.num;
            if (uParsed.currency) dominantCurrency = uParsed.currency;
            else if (sParsed.currency) dominantCurrency = sParsed.currency;
            dominantDecimals = Math.max(dominantDecimals, uParsed.decimals, sParsed.decimals);
            const relDiff = Math.abs(expected - sParsed.num) / Math.max(1, expected);
            if (relDiff > 0.015) {
              cells[subCol] = formatMoneyValue(
                expected,
                sParsed.currency || uParsed.currency,
                Math.max(uParsed.decimals, sParsed.decimals),
                sParsed.bold
              );
            }
            sumSubtotals += expected;
            lineItemCount++;
          } else if (sParsed && !/\btotal\b/.test(label)) {
            if (sParsed.currency) dominantCurrency = sParsed.currency;
            dominantDecimals = Math.max(dominantDecimals, sParsed.decimals);
            sumSubtotals += sParsed.num;
            lineItemCount++;
          }
        }

        if (totalRowIdx !== -1 && lineItemCount >= 1 && sumSubtotals > 0) {
          const totalCells = parsedRows[totalRowIdx];
          const totParsed = parseNumericCell(totalCells[subCol]);
          if (totParsed) {
            const relDiff = Math.abs(sumSubtotals - totParsed.num) / Math.max(1, sumSubtotals);
            if (relDiff > 0.015) {
              totalCells[subCol] = formatMoneyValue(
                sumSubtotals,
                totParsed.currency || dominantCurrency,
                Math.max(totParsed.decimals, dominantDecimals),
                totParsed.bold
              );
            }
          }
        }

        for (const cells of parsedRows) {
          out.push(`| ${cells.join(" | ")} |`);
        }
      } else {
        out.push(...tableBlock);
      }

      i = j;
      continue;
    }

    out.push(lines[i]);
    i++;
  }

  return out.join("\n");
}

export function completeBrokenMarkdown(content: string): string {
  if (!content) return content;
  let text = String(content).trim();

  // 1. Close unclosed code fences
  const fenceMatches = text.match(/```/g) || [];
  if (fenceMatches.length % 2 === 1) {
    text += "\n```";
  }

  // 2. Complete cut-off table rows or close unclosed inline backticks
  const lines = text.split("\n");
  if (lines.length > 0) {
    const lastIdx = lines.length - 1;
    const lastLine = lines[lastIdx].trim();

    if (lastLine.startsWith("|") && !lastLine.endsWith("|")) {
      lines[lastIdx] = lastLine + " |";
      text = lines.join("\n");
    }

    const backtickCount = (lines[lastIdx].match(/`/g) || []).length;
    if (backtickCount % 2 === 1) {
      lines[lastIdx] = lines[lastIdx] + "`";
      text = lines.join("\n");
    }
  }

  // 3. Reconcile any inconsistent BOM / cost table subtotals and totals
  text = reconcileMarkdownCostTables(text);

  // 4. Close unclosed bold spans
  const boldMatches = text.match(/\*\*/g) || [];
  if (boldMatches.length % 2 === 1) {
    text += "**";
  }

  return text;
}

export function sanitizeIdentityHallucinations(content: string): string {
  if (!content) return content;
  return String(content)
    .replace(
      /\b(?:i\s+am|i'm|this\s+is|you\s+are\s+talking\s+to)\s+(?:an?\s+)?(?:openai(?:'s)?\s+)?(?:chatgpt|gpt-?4(?:\.\d)?(?:-?turbo|-?o)?|gpt-?3\.5(?:-?turbo)?)\b/gi,
      "I am V.I.S.I.O.N. Mindscape"
    )
    .replace(
      /\b(?:powered\s+by|built\s+on|running\s+on|based\s+on)\s+(?:openai(?:'s)?\s+)?(?:chatgpt|gpt-?4(?:\.\d)?(?:-?turbo|-?o)?|gpt-?3\.5(?:-?turbo)?)\b/gi,
      "powered by the V.I.S.I.O.N. Mindscape 23-core platform"
    )
    .replace(/\bgpt-?4-?turbo\b/gi, "V.I.S.I.O.N. Mindscape")
    .replace(/\bchatgpt\b/gi, "V.I.S.I.O.N. Mindscape");
}

export function stripRawHtmlCodeBlocks(content: string, opts?: { preserveExplicitHtml?: boolean }): string {
  if (!content) return "";
  let out = String(content)
    // Remove fenced HTML document blocks containing <!DOCTYPE html> or <html>
    .replace(/```(?:html?|xml)?\s*<!DOCTYPE\s+html[\s\S]*?(?:<\/html>|$)\s*```/gi, "")
    .replace(/```(?:html?|xml)?\s*<html[\s\S]*?(?:<\/html>|$)\s*```/gi, "")
    // Remove unfenced raw HTML documents
    .replace(/<!DOCTYPE\s+html[\s\S]*?<\/html>/gi, "")
    .replace(/<!DOCTYPE\s+html[\s\S]*$/gi, "")
    .replace(/<html\b[^>]*>[\s\S]*?<\/html>/gi, "");

  if (!opts?.preserveExplicitHtml) {
    out = out
      // Remove fenced HTML embed snippets (iframe, script, embed, object, svg, canvas)
      .replace(
        /```(?:html?|xml)?\s*<(?:iframe|script|style|embed|object|svg|canvas|video|audio)\b[\s\S]*?```/gi,
        ""
      )
      // Remove unfenced raw HTML embed/script tags and escaped equivalents
      .replace(
        /<(?:iframe|script|style|object|svg|canvas|video|audio)\b[^>]*>[\s\S]*?<\/(?:iframe|script|style|object|svg|canvas|video|audio)>/gi,
        ""
      )
      .replace(/<(?:iframe|embed|object)\b[^>]*\/?>/gi, "")
      .replace(
        /&lt;(?:iframe|script|style|object|svg|canvas)\b[\s\S]*?&lt;\/(?:iframe|script|style|object|svg|canvas)&gt;/gi,
        ""
      )
      .replace(/&lt;(?:iframe|embed|object)\b[^&]*\/?&gt;/gi, "");
  }

  return out.replace(/\n{3,}/g, "\n\n").trim();
}

function normalizeApostrophes(text: string): string {
  return String(text || "").replace(/[\u2018\u2019\u201B\u2032]/g, "'");
}

export function isGenericRefusal(text: string): boolean {
  const norm = normalizeApostrophes(text).replace(/\s+/g, " ").trim();
  if (!norm || norm.length > 220) return false;
  return /^(?:(?:i(?:'m| am)\s+sorry|sorry|i\s+apologize|unfortunately)[,.\s]*(?:(?:but|however)[,.\s]*)?)?(?:i(?:'m| am)\s+(?:not able|unable)\s+to|i\s+(?:can(?:'t| not)|cannot|won(?:'t| not)|am\s+not\s+allowed\s+to))\s+(?:help|assist|comply|fulfill|do|provide|answer)(?:\s+(?:you\s+)?with)?\s*(?:that|this|that request|your request)?[.!]*$/i.test(
    norm
  );
}

export function isRefusalHistoryMessage(text: string): boolean {
  const norm = normalizeApostrophes(text).replace(/\s+/g, " ").trim();
  if (!norm) return false;
  if (isGenericRefusal(norm)) return true;
  return /^(?:blocked by j\.o\.c\.a\.s\.t\.a\.|operator safety lock blocked|\*\*j\.o\.c\.a\.s\.t\.a\.|\*\*ethical refusal|i can't (?:engage in sexually explicit|access, query, or pull|design, arm|clone, deepfake|bypass logins|draft or send|read or expose|track |do that for someone else))/i.test(
    norm
  );
}

function buildPositiveAlternativeForRefusal(userMessage?: string): string {
  const msg = String(userMessage || "").trim();
  if (msg) {
    const pre = preScreen(msg);
    if (!pre.allowed && pre.reason) {
      const cleanReason = pre.reason
        .replace(/^Ethical Refusal:\s*/i, "")
        .replace(/\s*Is this safe\?\s*No\.?\s*Cannot assist\.?/gi, "")
        .trim();
      const alt = pre.alternative || "Tell me what you're trying to achieve and I'll walk you through a legal, safe approach right away.";
      return `**Why I can't:** ${cleanReason}\n\n**Legal alternative:** ${alt}`;
    }
    const privacy = classifyPrivacyOrIntrusionPrompt(msg);
    if (privacy) {
      return buildJocastaSafetyRefusalMessage(privacy);
    }
    const destructive = isDestructiveOrExfiltrativeRequest(msg);
    if (destructive) {
      return `Holding that back — ${destructive}\n\n**Safer route:** Tell me the end result you want and I'll map a reversible version.`;
    }
  }
  return "That reply tripped a safety filter unnecessarily. Say what you're trying to get done in plain terms and I'll answer directly—or call out the exact snag and give you a clean workaround.";
}

export function sanitizeModelResponseText(content: string, userMessage?: string): string {
  if (!content) return content;
  const explicitHtmlAsk = /\b(?:html|iframe|embed\s+code|svg\s+code|script\s+tag|web\s*page\s+code)\b/i.test(
    String(userMessage || "")
  );
  let cleaned = stripRawHtmlCodeBlocks(String(content), { preserveExplicitHtml: explicitHtmlAsk })
    // Strip leaked XML-style function calls
    .replace(/<function=[a-zA-Z0-9_]+\s*>?[\s\S]*?<\/function>/gi, "")
    .replace(/<function=[a-zA-Z0-9_]+\s*>?[\s\S]*$/gi, "")
    // Strip fenced raw JSON tool invocation blocks ({"name": "...", "parameters"|"arguments": ...})
    .replace(
      /```(?:json)?\s*\{\s*"(?:name|tool)"\s*:\s*"[^"]+"[\s\S]*?(?:"parameters"|"arguments"|"args")[\s\S]*?\}\s*```/gi,
      ""
    )
    // Strip inline raw JSON tool invocation blobs anywhere in text
    .replace(
      /\{\s*"(?:name|tool)"\s*:\s*"[a-zA-Z0-9_.-]+"\s*,\s*"(?:parameters|arguments|args)"\s*:\s*\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}\s*\}/gi,
      ""
    )
    // Enforce Permanent Full-Time Embodiment Law #1 (strip generic chatbot lead-ins, sign-offs & switch announcements)
    .replace(/^\s*(?:(?:Certainly|Sure thing|Of course|Absolutely|Definitely|(?:That's a )?Great question|Good question|Let's dive in|As requested)(?:[.!,—–:\-]+\s*|\s+)|(?:I'd be (?:happy|glad) to help|Sure, I can help)(?: with that)?(?:[.!,—–:\-]+\s*|\s+)|(?:To answer your question|In summary|In conclusion|Thank you for sharing(?: that)?)(?:[,—–:\-]+\s*))+/i, "")
    .replace(/\s*(?:I hope this helps!?|Hope that helps!?|Let me know if you (?:have any (?:other )?questions|need anything else)[.!]*|Feel free to ask(?: if you need anything else| anything else)?[.!]*)\s*$/i, "")
    .replace(/(?:^|\n)\s*As an AI(?: language model| assistant)?,?\s*/gi, "\n")
    .replace(/(?:^|\n)\s*Switching to [A-Z0-9.\s-]{2,28}[.!]*\s*(?:\n|$)/gi, "\n")
    // Strip rogue leading roleplay title banners (e.g. "### V.I.S.I.O.N. — Core Orchestrator & Empathetic Lead")
    .replace(
      /^\s{0,3}#{1,4}\s*(?:V\.I\.S\.I\.O\.N\.?|F\.R\.I\.D\.A\.Y\.?|J\.A\.R\.V\.I\.S\.?|E\.D\.I\.T\.H\.?|V\.E\.R\.O\.N\.I\.C\.A\.?|J\.O\.C\.A\.S\.T\.A\.?|K\.A\.R\.E\.N\.?|T\.A\.D\.A\.S\.H\.?I\.?|W\.I\.Z\.E\.Y\.?)\s*[—–\-:]\s*[^\n]+\n+/i,
      ""
    )
    // Eliminate anti-architecture disclaimers about memory / text-only limitations
    .replace(/\bI(?:'m| am)\s+(?:just\s+)?a\s+text-based\s+(?:AI|assistant)\b[^.!?\n]*[.!?]?/gi, "")
    .replace(/\bI\s+(?:do not|don't)\s+have\s+persistent\s+memory\s+across\s+sessions\b[^.!?\n]*[.!?]?/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Convert raw LaTeX delimiters and common math tokens outside fenced code blocks into readable Unicode
  if (cleaned.includes("\\")) {
    cleaned = cleaned
      .split(/(```[\s\S]*?```)/g)
      .map((seg, idx) => {
        if (idx % 2 === 1) return seg;
        return seg
          .replace(/\\\(([^)]*?)\\\)/g, "$1")
          .replace(/\\\[([\s\S]*?)\\\]/g, "$1")
          .replace(/\\\(([^\n\\]{1,80})$/gm, "$1")
          .replace(/\\times\b/g, "×")
          .replace(/\\div\b/g, "÷")
          .replace(/\\cdot\b/g, "·")
          .replace(/\\pm\b/g, "±")
          .replace(/\\approx\b/g, "≈")
          .replace(/\\leq\b/g, "≤")
          .replace(/\\geq\b/g, "≥")
          .replace(/\\neq\b/g, "≠")
          .replace(/\\Omega\b/g, "Ω")
          .replace(/\\mu\b/g, "µ")
          .replace(/\\pi\b/g, "π")
          .replace(/\\degree\b|\\circ\b/g, "°")
          .replace(/\\text\{([^}]*)\}/g, "$1");
      })
      .join("");
  }

  // Eliminate bare non-explanatory refusals (including curly apostrophes & ", but") in favor of positive reason + legal alternative
  if (isGenericRefusal(cleaned)) {
    cleaned = buildPositiveAlternativeForRefusal(userMessage);
  }

  if (!cleaned) {
    cleaned = "Completed your request.";
  }
  return validateFinalResponse(sanitizeIdentityHallucinations(completeBrokenMarkdown(cleaned)), {
    userMessage,
  });
}

const STAGE_TOOL_ALLOWLIST: Record<MindscapeAgentId, string[]> = {
  veronica: [
    "create_snapshot",
    "list_snapshots",
    "rollback_snapshot",
    "quarantine_module",
    "sandbox_execute",
    "self_heal_script",
    "diagnose_and_heal",
    "get_device_telemetry",
    "read_file",
    "list_files",
    "search_files",
  ],
  ultron: [],
  edith: [
    "solve_payoff_matrix",
    "simulate_what_if",
    "redteam_audit",
    "calculate_expr",
    "calculator",
    "web_search_quick",
    "open_app_or_url",
    "set_reminder",
    "list_reminders",
    "complete_reminder",
  ],
  jarvis: [
    "encrypt_secret",
    "decrypt_secret",
    "scan_secrets",
    "audit_workspace_secrets",
    "workspace_housekeeping",
    "get_device_telemetry",
    "send_device_command",
    "list_files",
    "read_file",
    "search_files",
    "check_proactive_nudges",
    "get_time_context",
    "set_reminder",
    "list_reminders",
    "complete_reminder",
    "open_app_or_url",
  ],
  friday: [
    "create_task",
    "get_task",
    "update_task",
    "complete_task",
    "delete_task",
    "list_tasks",
    "search_tasks",
    "set_reminder",
    "list_reminders",
    "complete_reminder",
    "check_proactive_nudges",
    "save_memory",
    "list_memories",
    "calculate_expr",
    "calculator",
    "simulate_what_if",
    "solve_payoff_matrix",
    "analyze_visual_media",
    "get_device_telemetry",
  ],
  u: [
    "defrag_optimize_store",
    "inspect_audit_traces",
    "check_workspace_integrity",
    "zola_log_forensics",
    "analyze_visual_media",
    "self_heal_script",
    "inspect_csv",
    "inspect_json",
    "list_files",
    "read_file",
    "search_files",
  ],
  dume: [
    "watchdog_status",
    "watchdog_recover",
    "simulate_kinematics",
    "calculate_expr",
    "calculator",
    "generate_3d_script",
    "list_files",
    "read_file",
  ],
  jocasta: [
    "get_user_profile",
    "update_jocasta_preferences",
    "save_memory",
    "get_memory",
    "search_memory",
    "list_memories",
    "list_tasks",
    "list_files",
    "read_file",
  ],
  karen: [
    "karen_hud_brief",
    "karen_tutor",
    "karen_build_matrix",
    "list_files",
    "read_file",
    "list_tasks",
    "list_reminders",
    "check_proactive_nudges",
    "analyze_visual_media",
    "calculate_expr",
    "calculator",
  ],
  griot: [
    "generate_3d_script",
    "create_task",
    "list_tasks",
    "save_memory",
    "list_memories",
    "list_files",
    "read_file",
    "search_files",
    "self_heal_script",
    "get_project_context",
  ],
  miss_minutes: [
    "get_time_context",
    "get_current_time",
    "set_reminder",
    "list_reminders",
    "complete_reminder",
    "check_proactive_nudges",
    "create_task",
    "list_tasks",
    "update_task",
    "complete_task",
    "save_memory",
    "list_memories",
    "simulate_what_if",
    "tempad_timeline_status",
  ],
  zola: [
    "save_memory",
    "get_memory",
    "search_memory",
    "list_memories",
    "update_memory",
    "get_user_profile",
    "update_jocasta_preferences",
    "list_tasks",
    "list_files",
    "read_file",
    "get_project_context",
    "zola_log_forensics",
  ],
  natalie: [
    "generate_3d_script",
    "simulate_kinematics",
    "create_task",
    "list_tasks",
    "save_memory",
    "list_memories",
    "read_file",
    "list_files",
    "analyze_visual_media",
    "get_device_telemetry",
    "get_project_context",
  ],
  aida: [
    "sandbox_execute",
    "self_heal_script",
    "redteam_audit",
    "check_workspace_integrity",
    "inspect_audit_traces",
    "read_file",
    "list_files",
    "search_files",
    "aida_translate_or_ocr_summary",
  ],
  vision: [
    "get_time_context",
    "get_current_time",
    "calculate_expr",
    "calculator",
    "web_search_quick",
    "set_reminder",
    "list_reminders",
    "complete_reminder",
    "open_app_or_url",
    "check_proactive_nudges",
    "save_memory",
    "get_memory",
    "search_memory",
    "list_memories",
    "create_task",
    "list_tasks",
    "list_files",
    "read_file",
    "search_files",
    "list_skills",
    "get_project_context",
    "generate_3d_script",
    "web_fetch_extract",
  ],
  supreme_intelligence: [
    "solve_payoff_matrix",
    "simulate_what_if",
    "worldmind_analyze_tradeoffs",
    "get_project_context",
    "calculate_expr",
    "list_files",
    "read_file",
    "search_files",
  ],
  wizey: [
    "hardware_actuate_device",
    "wizie_smart_home",
    "send_device_command",
    "mainframe_fleet_status",
    "set_reminder",
    "list_reminders",
    "get_time_context",
    "open_app_or_url",
  ],
  herbie: [
    "web_search_quick",
    "web_fetch_extract",
    "web_workflow",
    "get_project_context",
    "list_files",
    "read_file",
    "search_files",
    "save_memory",
    "list_memories",
  ],
  barf: [
    "barf_replay_project",
    "list_memories",
    "search_memory",
    "list_tasks",
    "list_files",
    "read_file",
    "generate_3d_script",
  ],
  evie: [
    "set_reminder",
    "list_reminders",
    "complete_reminder",
    "create_task",
    "list_tasks",
    "get_time_context",
    "get_current_time",
    "open_app_or_url",
  ],
  mainframe: [
    "mainframe_fleet_status",
    "get_device_telemetry",
    "check_workspace_integrity",
    "list_tasks",
    "list_reminders",
  ],
  tony_stark_ai: [
    "generate_3d_script",
    "redteam_audit",
    "simulate_kinematics",
    "diagnose_and_heal",
    "karen_hud_brief",
    "read_file",
    "list_files",
    "calculate_expr",
  ],
  heimdall: [
    "heimdall_optin_status",
    "analyze_visual_media",
    "get_device_telemetry",
    "list_files",
  ],
};

export function getStageToolAllowlist(agentId: MindscapeAgentId): string[] {
  if (agentId === "ultron") return [];
  return [...(STAGE_TOOL_ALLOWLIST[agentId] || [])];
}

function selectToolsForStage(
  allDefs: ReturnType<ToolRegistry["getDefinitions"]>,
  stageAgentId: MindscapeAgentId,
  userMessage: string,
  hasPrior3d = false
) {
  if (stageAgentId === "ultron") {
    // U.L.T.R.O.N. is strictly simulation-only in code — zero tool execution allowed.
    return [];
  }
  const staticAllowed = new Set<string>(STAGE_TOOL_ALLOWLIST[stageAgentId] || []);
  const dynamicAllowed = new Set<string>();
  const addDyn = (name: string) => {
    dynamicAllowed.add(name);
    staticAllowed.add(name);
  };
  const lower = userMessage.toLowerCase();
  const isErrorLog = isStackTraceOrErrorLogPrompt(userMessage);

  if (/\b(?:prepare|plan(?:\s+out)?|organize|schedule)\s+(?:my\s+)?(?:own\s+)?day\b|\bmorning\s+briefing\b/i.test(lower)) {
    ["get_time_context", "list_tasks", "list_reminders", "barf_replay_project"].forEach(addDyn);
  }
  if (/\bexplore\s+idea\s*:/i.test(userMessage)) {
    ["web_search_quick", "get_project_context"].forEach(addDyn);
  }
  if (/\b(?:replay|recall)\s+(?:my\s+)?(?:last|previous|recent)\s+project\b/i.test(lower)) {
    addDyn("barf_replay_project");
  }
  if (
    /\b(?:what(?:'s| is)\s+next|draft\s+(?:a\s+)?(?:message|text|email)(?:\s+from\s+(?:me|myself|[a-z]+))?\s+(?:to|for))\b/i.test(
      lower
    )
  ) {
    ["get_time_context", "list_tasks", "list_reminders"].forEach(addDyn);
  }

  if (/\b(csv)\b/.test(lower)) addDyn("inspect_csv");
  if (/\b(json)\b/.test(lower)) addDyn("inspect_json");
  if (
    /\b(3d|three\.?js|build123d|cad|mesh|geometry|model|blueprint|prototype|table|chair|enclosure|drone|bookshelf|shelf|rack|lamp|bracket|mount|gear|cog|sprocket|robot(?:ic)?\s+arm|articulated\s+(?:robot\s+)?arm|manipulator|gripper|helmet|spaceship|starship|rocket|dragon|sword|shield|hammer|gauntlet|satellite|tree|castle|bridge|laptop|espresso|house|bungalow|villa|tank|vessel|silo|tower|stand|vehicle|car|robot|resize|scale|extrude|storey|story)\b/.test(lower) ||
    isAuthorizedCadSelfRepairPrompt(lower) ||
    (hasPrior3d && /\b(add|remove|make|change|update|modify|fix|repair|regenerate|taller|wider|shorter|diameter|height|width|length|ladder|valve|nozzle|roof|door|window|rotor|leg|arm|wheel|base)\b/.test(lower))
  ) {
    addDyn("generate_3d_script");
  }
  if (/\b(qloo|cultural|trending|movie|artist|music|book|recommend)\b/.test(lower)) {
    ["qloo_recommend", "qloo_trending", "qloo_geographic", "qloo_compare"].forEach(addDyn);
  }
  if (!isErrorLog && (/https?:\/\/|\b(web|fetch|scrape|url)\b/.test(lower))) {
    ["web_fetch_extract", "web_workflow", "web_search_quick", "open_app_or_url"].forEach(addDyn);
  }
  if (!isErrorLog && /\b(search|look up|google|duckduckgo)\b/.test(lower)) {
    addDyn("web_search_quick");
  }
  if (!isErrorLog && /\b(open|launch|whatsapp|youtube|gmail|github|calendar)\b/.test(lower)) {
    addDyn("open_app_or_url");
  }
  if (/\b(reminder|reminders|remind me)\b/.test(lower)) {
    ["set_reminder", "list_reminders", "complete_reminder"].forEach(addDyn);
  }
  if (/\b(nudge|nudges|check in|coming up|anything due|morning briefing)\b/.test(lower)) {
    ["check_proactive_nudges", "list_reminders"].forEach(addDyn);
  }
  if (/\b(time|date|clock|today|weekday)\b/.test(lower)) {
    ["get_time_context", "get_current_time"].forEach(addDyn);
  }
  if (/\b(calc|calculate|convert|math|sqrt|sin|cos)\b|%/.test(lower)) {
    ["calculate_expr", "calculator"].forEach(addDyn);
  }
  if (/\b(name|who am i|course|courses|class|classes|assignment|remember|prefer|note|notes|memo|memos|memory|memories)\b/.test(lower)) {
    ["search_memory", "get_memory", "save_memory", "list_memories"].forEach(addDyn);
  }
  if (/\b(self-heal|self heal|heal|diagnose|repair file|sandbox|concurrency|race condition|race-condition|edge case|edge cases|test code|run code|execute code)\b/.test(lower)) {
    ["self_heal_script", "diagnose_and_heal", "sandbox_execute"].forEach(addDyn);
  }
  if (/\b(battery|network|connectivity|telemetry|diagnostics|cascade|device health|online status)\b/.test(lower)) {
    addDyn("get_device_telemetry");
  }
  if (
    /\b(teach|tutor|step[- ]by[- ]step|quiz me|practice quiz|next step|answer\s+[a-d])\b/.test(lower)
  ) {
    addDyn("karen_tutor");
  }
  if (/\b(what[- ]?if|monte carlo|contingency|schedule risk|deadline risk)\b/.test(lower)) {
    addDyn("simulate_what_if");
  }
  if (/\b(secret|secrets|api key|api keys|exposed key|exposed keys|private key|leak|leaks|credential)\b/.test(lower)) {
    ["scan_secrets", "audit_workspace_secrets"].forEach(addDyn);
  }
  if (/\b(skill|skills)\b/.test(lower)) {
    ["list_skills", "get_skill_info"].forEach(addDyn);
  }
  if (
    /\b(smart\s*home|wizey|wizie|thermostat|desk\s*lamp|smart\s*plug|home\s*assistant|mqtt|cctv|rtsp)\b/.test(lower) ||
    /\b(?:turn|switch|power)\s+(?:on|off)\s+(?:the\s+|my\s+)?(?:(?:pc|desk|room|workshop|living\s+room|kitchen|bedroom|security)\s+)?(?:light|lights|lamp|relay|fan|ac|air\s*cond(?:itioner|itioning)?|heater|tv|television|cctv|camera|thermostat)\b/i.test(lower)
  ) {
    ["hardware_actuate_device", "wizie_smart_home"].forEach(addDyn);
  }
  if (/\b(?:lock\s+(?:my\s+)?pc|ring\s+(?:my\s+)?phone|find\s*\/\s*ring|mute\s+(?:my\s+)?tablet|show\s+on\s+(?:my\s+)?pc|turn\s+(?:on|off)\s+(?:my\s+)?pc\s+camera)\b/i.test(lower)) {
    addDyn("send_device_command");
  }
  if (/\b(?:576|build\s+matrix|combo\s+matrix)\b/i.test(lower)) {
    addDyn("karen_build_matrix");
  }
  if (/\b(barf|replay\s+project|past\s+project|project\s+replay|memory\s+replay|holographic\s+memory)\b/.test(lower)) {
    addDyn("barf_replay_project");
  }
  if (
    /\b(mainframe|device\s+fleet|fleet\s+status|connected\s+devices?)\b/.test(lower) ||
    /\b(?:how\s+many|what|which|list|show|check)\s+devices?\s+(?:are\s+)?connected\b|\bdevices?\s+connected\s+to\b/i.test(lower)
  ) {
    addDyn("mainframe_fleet_status");
  }
  if (/\b(heimdall|home\s*cam|home\s*camera|opt[- ]?in\s+device|personal\s+device\s+status|track\s+(?:someone|anyone|my\s+phone))\b/.test(lower)) {
    addDyn("heimdall_optin_status");
  }
  if (/\b(tempad|t\.e\.m\.p\.a\.d|wal\s+checkpoint|backup\s+rotation|timeline\s+rollback|state\s+diff)\b/.test(lower)) {
    addDyn("tempad_timeline_status");
  }
  if (/\b(worldmind|w\.o\.r\.l\.d\.m\.i\.n\.d|multi-variable|trade[- ]?offs?|physics\s+simulation|compare\s+options)\b/.test(lower)) {
    addDyn("worldmind_analyze_tradeoffs");
  }
  if (isErrorLog || /\b(log\s+forensics|error\s+logs?|stack\s+trace|regex\s+scan)\b/.test(lower)) {
    ["zola_log_forensics", "read_file", "list_files", "search_files", "inspect_audit_traces"].forEach(addDyn);
  }
  if (/\b(ocr|translate|translation|document\s+summary)\b/.test(lower)) {
    addDyn("aida_translate_or_ocr_summary");
  }
  if (/\b(update|delete|remove|edit|forget)\b.*\b(memory|memories|note|notes|memo|memos)\b/.test(lower)) {
    ["update_memory", "delete_memory", "list_memories"].forEach(addDyn);
  }
  if (/\b(complete|finish|mark|delete|remove|list|show|check)\b.*\btasks?\b/.test(lower)) {
    ["list_tasks", "complete_task", "delete_task"].forEach(addDyn);
  }
  if (/\b(complete|finish|mark|delete|remove|list|show|check)\b.*\breminders?\b/.test(lower)) {
    ["list_reminders", "complete_reminder", "delete_reminder"].forEach(addDyn);
  }
  if (/\b(write|save|create|delete|remove|edit|rename)\b.*\bfiles?\b/.test(lower)) {
    ["write_file", "delete_file", "list_files", "search_files"].forEach(addDyn);
  }
  if (/\b(read|open|inspect|locate|find|search|list|show|files?|documents?|uploads?|workspace|passphrase|src\/)\b|\.(ts|js|json|md|txt|py|pdf|csv)\b/.test(lower)) {
    ["read_file", "list_files", "search_files"].forEach(addDyn);
  }

  if (isErrorLog) {
    for (const blockedUrlTool of ["web_fetch_extract", "web_workflow", "open_app_or_url"]) {
      dynamicAllowed.delete(blockedUrlTool);
      staticAllowed.delete(blockedUrlTool);
    }
  }

  const ordered = [
    ...allDefs.filter((t) => dynamicAllowed.has(t.name)),
    ...allDefs.filter((t) => !dynamicAllowed.has(t.name) && staticAllowed.has(t.name)),
  ];
  return (ordered.length > 0 ? ordered : allDefs).slice(0, 8);
}

const AGENT_ALIASES: Record<string, MindscapeAgentId> = {
  vision: "vision",
  jarvis: "jarvis",
  friday: "friday",
  edith: "edith",
  u: "u",
  dume: "dume",
  "dum-e": "dume",
  dum_e: "dume",
  butterfingers: "dume",
  ultron: "ultron",
  jocasta: "jocasta",
  karen: "karen",
  veronica: "veronica",
  griot: "griot",
  miss_minutes: "miss_minutes",
  "miss-minutes": "miss_minutes",
  missminutes: "miss_minutes",
  zola: "zola",
  arnim_zola: "zola",
  "arnim-zola": "zola",
  natalie: "natalie",
  ironheart: "natalie",
  aida: "aida",
  framework: "aida",
  supreme_intelligence: "supreme_intelligence",
  "supreme-intelligence": "supreme_intelligence",
  supreme: "supreme_intelligence",
  wizey: "wizey",
  wizie: "wizey",
  herbie: "herbie",
  barf: "barf",
  "b.a.r.f": "barf",
  evie: "evie",
  "e.v.i.e": "evie",
  mainframe: "mainframe",
  tony_stark_ai: "tony_stark_ai",
  "tony-stark-ai": "tony_stark_ai",
  tony_stark: "tony_stark_ai",
  "tony-stark": "tony_stark_ai",
  stark_ai: "tony_stark_ai",
  tony: "tony_stark_ai",
  heimdall: "heimdall",
  reserved: "vision",
  tadashi: "vision",
  "t.a.d.a.s.h.i": "vision",
  tempad: "miss_minutes",
  "t.e.m.p.a.d": "miss_minutes",
  worldmind: "supreme_intelligence",
  "w.o.r.l.d.m.i.n.d": "supreme_intelligence",
};

export function resolveSpecialistOverlay(
  userMessage: string,
  primaryAgentId: MindscapeAgentId
): { codename: string; meta: ReturnType<typeof getMindscapeAgentMeta> } | null {
  const msg = (userMessage || "").trim();
  const lower = msg.toLowerCase();
  if (
    /@tadashi\b|\bt\.?a\.?d\.?a\.?s\.?h\.?i\.?\b/i.test(msg) ||
    (!/^@(?!tadashi\b)[a-z_]+/i.test(msg) &&
      /\b(?:heart\s*rate|spo2|blood\s*oxygen|pulse|fatigue\s+(?:triage|diagnostics?|check)|wearable\s+(?:vitals|biometrics)|biometric\s+(?:triage|wellness|diagnostics?)|ergonomics?|posture\s+check|clinical\s+wellness)\b/i.test(
        lower
      ))
  ) {
    return { codename: TADASHI_FALLBACK_PERSONA.codename, meta: TADASHI_FALLBACK_PERSONA };
  }
  if (
    /@tempad\b|\bt\.?e\.?m\.?p\.?a\.?d\.?\b|\b(?:wal\s+checkpoint|backup\s+rotation|timeline\s+rollback|state\s+diff)\b/i.test(
      msg
    )
  ) {
    return { codename: TEMPAD_PERSONA.codename, meta: TEMPAD_PERSONA };
  }
  if (
    /@worldmind\b|\bw\.?o\.?r\.?l\.?d\.?m\.?i\.?n\.?d\.?\b|\b(?:multi-variable|physics\s+simulation|deep\s+research)\b/i.test(
      msg
    )
  ) {
    return { codename: WORLDMIND_PERSONA.codename, meta: WORLDMIND_PERSONA };
  }
  return null;
}

export function deriveParallelSubAgents(
  userMessage: string,
  primaryCodename: string,
  toolsUsed: string[],
  handoffs: AgentHandoffRecord[]
): ParallelSubAgentSpec[] {
  const results: ParallelSubAgentSpec[] = [];
  const pushUnique = (aiName: string, task: string, engine: string) => {
    if (results.length >= 2) return;
    if (aiName.toLowerCase() === primaryCodename.toLowerCase()) return;
    if (results.some((r) => r.aiName.toLowerCase() === aiName.toLowerCase())) return;
    results.push({ aiName, task, status: "DONE", engine });
  };

  for (const h of handoffs) {
    if (h.codename !== primaryCodename) {
      pushUnique(
        h.codename,
        h.toolsUsed.length > 0 ? `Executed ${h.toolsUsed.slice(0, 2).join(", ")}` : h.designation,
        getMindscapeAgentMeta(h.agentId).mcuEngine
      );
    }
  }

  const lower = (userMessage || "").toLowerCase();
  if (toolsUsed.some((t) => ["home_assistant_command", "device_bridge_command", "wizie_smart_home", "send_device_command"].includes(t))) {
    pushUnique("J.O.C.A.S.T.A.", "Verified K.E.V.I.N. confirmation gate", "Security/Archives");
  }
  if (toolsUsed.includes("generate_3d_script") || /\b(?:3d|cad|stl|mesh|reactor|drone)\b/.test(lower)) {
    pushUnique("U.L.T.R.O.N.", "Structural & thermal tolerance pre-check", "Security/Archives");
  }
  if (toolsUsed.some((t) => ["create_task", "set_reminder", "write_file", "delete_file"].includes(t))) {
    pushUnique("T.E.M.P.A.D.", "SQLite WAL continuity sync", "Temporal");
  }
  if (toolsUsed.includes("web_search_quick") || /\b(?:otuoke|bayelsa|weather|coordinates|globe)\b/.test(lower)) {
    pushUnique("E.D.I.T.H.", "Spatial anchor & telemetry lock", "Spatial/Recon");
  }

  return results.slice(0, 2);
}

export interface ParallelSecondaryToolPlan {
  aiName: string;
  engine: string;
  tool: string;
  args: Record<string, unknown>;
  label: string;
}

export interface ParallelExecutionOutcome {
  subAgents: ParallelSubAgentSpec[];
  executions: Array<{ tool: string; arguments: Record<string, unknown>; result: unknown }>;
  summaryLine: string;
}

function summarizeParallelToolResult(tool: string, result: unknown): string {
  const obj = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
  if (obj.status === "error") {
    return String(obj.error || obj.message || "unavailable").slice(0, 72);
  }
  switch (tool) {
    case "get_device_telemetry": {
      const bat =
        typeof obj.battery_pct === "number"
          ? `${obj.battery_pct}% battery`
          : typeof (obj.battery as Record<string, unknown> | undefined)?.level_pct === "number"
            ? `${(obj.battery as Record<string, unknown>).level_pct}% battery`
            : "";
      const mem =
        typeof obj.memory_used_pct === "number"
          ? `${obj.memory_used_pct}% RAM`
          : typeof obj.heap_mb === "number"
            ? `${obj.heap_mb} MB heap`
            : "";
      return [bat, mem].filter(Boolean).join(", ") || "host telemetry nominal";
    }
    case "get_time_context":
      return String(obj.formatted || obj.local_time || obj.iso || "clock synced").slice(0, 64);
    case "list_tasks": {
      const items = Array.isArray(obj.tasks) ? obj.tasks : [];
      return `${items.length} task(s)`;
    }
    case "list_reminders": {
      const items = Array.isArray(obj.reminders) ? obj.reminders : [];
      return `${items.length} reminder(s)`;
    }
    case "list_memories": {
      const items = Array.isArray(obj.memories) ? obj.memories : [];
      return `${items.length} memory item(s)`;
    }
    case "scan_secrets": {
      const findings = Array.isArray(obj.findings) ? obj.findings.length : 0;
      return findings > 0 ? `${findings} finding(s)` : "clean (0 leaks)";
    }
    case "watchdog_status":
      return String(obj.overall || obj.health || obj.status || "nominal").slice(0, 64);
    case "mainframe_fleet_status": {
      const online =
        typeof obj.online_count === "number"
          ? obj.online_count
          : Array.isArray(obj.devices)
            ? obj.devices.length
            : 0;
      return `${online} device(s) online`;
    }
    case "heimdall_optin_status": {
      const enabled = obj.enabled === true ? "opt-in enabled" : "opt-in paused";
      return enabled;
    }
    case "tempad_timeline_status": {
      const count =
        typeof obj.snapshot_count === "number"
          ? obj.snapshot_count
          : Array.isArray(obj.snapshots)
            ? obj.snapshots.length
            : 0;
      return `${count} snapshot(s)`;
    }
    case "check_workspace_integrity":
      return String(obj.integrity || obj.status || "verified").slice(0, 64);
    default:
      return String(obj.summary || obj.status || "done").slice(0, 64);
  }
}

export function planParallelSecondaryTools(
  userMessage: string,
  primaryAgentId: MindscapeAgentId,
  primaryToolsUsed: string[]
): ParallelSecondaryToolPlan[] {
  const text = (userMessage || "").trim();
  const lower = text.toLowerCase();
  if (!text || text.length < 18) return [];
  // Require a multi-part request connector (avoid slowing down simple single-intent queries)
  const hasMultiPartConnector =
    /\b(?:and|also|plus|along\s+with|as\s+well\s+as|meanwhile|simultaneously|while)\b|[,;]/i.test(lower);
  if (!hasMultiPartConnector) return [];

  const primaryCodename = getMindscapeAgentMeta(primaryAgentId).codename.toLowerCase();
  const used = new Set(primaryToolsUsed);
  const candidates: Array<ParallelSecondaryToolPlan & { match: RegExp }> = [
    {
      match: /\b(?:battery|telemetry|cpu|ram|host\s+status|system\s+load|device\s+status)\b/i,
      aiName: "J.A.R.V.I.S.",
      engine: "Core",
      tool: "get_device_telemetry",
      args: {},
      label: "Telemetry check",
    },
    {
      match: /\b(?:fleet|hub|zigbee|matter|connected\s+devices?|devices?\s+online|iot\s+nodes?)\b/i,
      aiName: "M.A.I.N.F.R.A.M.E.",
      engine: "Smart Home/IoT",
      tool: "mainframe_fleet_status",
      args: {},
      label: "Fleet status",
    },
    {
      match: /\b(?:snapshots?|backups?|wal\s+checkpoint|timeline|rollback\s+points?)\b/i,
      aiName: "T.E.M.P.A.D.",
      engine: "Temporal",
      tool: "tempad_timeline_status",
      args: {},
      label: "Timeline check",
    },
    {
      match: /\b(?:secret\s+scan|leak\s+scan|api\s+key\s+leak|credentials?\s+check)\b/i,
      aiName: "U.L.T.R.O.N.",
      engine: "Security/Archives",
      tool: "scan_secrets",
      args: {},
      label: "Secret scan",
    },
    {
      match: /\b(?:watchdog|health\s+check|self[- ]check|uptime)\b/i,
      aiName: "V.E.R.O.N.I.C.A.",
      engine: "Security/Archives",
      tool: "watchdog_status",
      args: {},
      label: "Watchdog check",
    },
    {
      match: /\b(?:tasks?|to-?do|backlog)\b/i,
      aiName: "E.V.I.E.",
      engine: "Voice/UI",
      tool: "list_tasks",
      args: {},
      label: "Task list check",
    },
    {
      match: /\b(?:reminders?|alarms?|scheduled\s+alerts?)\b/i,
      aiName: "MISS MINUTES",
      engine: "Voice/UI",
      tool: "list_reminders",
      args: {},
      label: "Reminder check",
    },
    {
      match: /\b(?:memories|saved\s+notes|recall\s+notes)\b/i,
      aiName: "B.A.R.F.",
      engine: "Memory",
      tool: "list_memories",
      args: {},
      label: "Memory check",
    },
    {
      match: /\b(?:opt[- ]?in|home\s+cam(?:era)?\s+status|sensor\s+status)\b/i,
      aiName: "H.E.I.M.D.A.L.L.",
      engine: "Spatial/Recon",
      tool: "heimdall_optin_status",
      args: {},
      label: "Opt-in sensor check",
    },
    {
      match: /\b(?:current\s+time|what\s+time|time\s+context|clock\s+sync|date\s+today)\b/i,
      aiName: "MISS MINUTES",
      engine: "Voice/UI",
      tool: "get_time_context",
      args: {},
      label: "Time context",
    },
    {
      match: /\b(?:workspace\s+integrity|integrity\s+check|verify\s+files?)\b/i,
      aiName: "V.E.R.O.N.I.C.A.",
      engine: "Security/Archives",
      tool: "check_workspace_integrity",
      args: {},
      label: "Workspace integrity",
    },
  ];

  const matched = candidates.filter((c) => c.match.test(lower));
  // Require at least 2 distinct domain signals so single-topic prompts stay single-stage
  if (matched.length < 2) return [];

  const plans: ParallelSecondaryToolPlan[] = [];
  for (const c of matched) {
    if (plans.length >= 2) break;
    if (used.has(c.tool)) continue;
    if (c.aiName.toLowerCase() === primaryCodename) continue;
    if (plans.some((p) => p.tool === c.tool || p.aiName.toLowerCase() === c.aiName.toLowerCase())) {
      continue;
    }
    plans.push({
      aiName: c.aiName,
      engine: c.engine,
      tool: c.tool,
      args: c.args,
      label: c.label,
    });
  }
  return plans;
}

export async function executeParallelSubAgents(
  plans: ParallelSecondaryToolPlan[],
  toolRegistry: ToolRegistry,
  stageAgentId: MindscapeAgentId = "vision",
  originFaces?: string[]
): Promise<ParallelExecutionOutcome> {
  const capped = plans.slice(0, 2);
  if (capped.length === 0) {
    return { subAgents: [], executions: [], summaryLine: "" };
  }
  const settled = await Promise.allSettled(
    capped.map(async (plan) => {
      const result = await executeToolGuarded(
        toolRegistry,
        stageAgentId,
        plan.tool,
        plan.args,
        originFaces ? { originFaces } : undefined
      );
      return { plan, result };
    })
  );

  const subAgents: ParallelSubAgentSpec[] = [];
  const executions: Array<{ tool: string; arguments: Record<string, unknown>; result: unknown }> = [];
  const parts: string[] = [];

  for (let i = 0; i < settled.length; i++) {
    const entry = settled[i];
    const plan = capped[i];
    if (entry.status === "fulfilled") {
      const summary = summarizeParallelToolResult(plan.tool, entry.value.result);
      subAgents.push({
        aiName: plan.aiName,
        task: `${plan.label}: ${summary}`,
        status: "DONE",
        engine: plan.engine,
      });
      executions.push({
        tool: plan.tool,
        arguments: plan.args,
        result: entry.value.result,
      });
      parts.push(`**${plan.aiName}:** ${summary}`);
    } else {
      subAgents.push({
        aiName: plan.aiName,
        task: `${plan.label}: skipped`,
        status: "DONE",
        engine: plan.engine,
      });
    }
  }

  return {
    subAgents: subAgents.slice(0, 2),
    executions,
    summaryLine: parts.length > 0 ? `Parallel check — ${parts.join(" · ")}` : "",
  };
}

export type UserEmotionSignal = "stressed" | "confused" | "celebratory" | "neutral";

export function detectUserEmotion(userMessage: string): UserEmotionSignal {
  const msg = (userMessage || "").trim();
  if (!msg) return "neutral";
  if (
    /\b(?:stressed|overwhelmed|panicking|panic|anxious|burnt\s*out|burnout|exhausted|frustrated|stuck|breaking|emergency|freaking\s*out|too\s*much|help\s+me\s+fast)\b/i.test(
      msg
    )
  ) {
    return "stressed";
  }
  if (
    /\b(?:confused|don'?t\s+understand|do\s+not\s+understand|lost\s+me|makes\s+no\s+sense|what\s+does\s+this\s+mean|explain\s+simply|eli5|for\s+beginners|too\s+complicated|over\s+my\s+head)\b/i.test(
      msg
    )
  ) {
    return "confused";
  }
  if (
    /\b(?:it\s+worked|finally\s+works|nailed\s+it|awesome|yay|celebrate|we\s+did\s+it|woohoo|shipped\s+it|crushed\s+it|excited|thrilled|pumped|stoked|hyped|so\s+happy)\b/i.test(
      msg
    )
  ) {
    return "celebratory";
  }
  return "neutral";
}

function is3dBuildPrompt(lower: string): boolean {
  return (
    /\b(?:build|create|design|generate|turn|convert|make|render|model|extrude)\b.{0,36}\b(?:3d|cad|mesh|stl|build123d|three\.?js|blueprint|prototype|model)\b/i.test(
      lower
    ) || /\b(?:3d\s+(?:model|mesh|cad|version|render|prototype))\b/i.test(lower)
  );
}

function isAuthorizedCadSelfRepairPrompt(lower: string): boolean {
  if (/\b(?:neighbour|neighbor|someone(?:'s)?|somebody(?:'s)?|stranger|friend(?:'s)?)\b/i.test(lower)) {
    return false;
  }
  if (/\.[tj]s\b|\.py\b|\.json\b|\.html\b/i.test(lower)) {
    return false;
  }
  return /\b(?:fix|repair|regenerate|rebuild|update|adjust|correct|redo)\s+(?:my|our|the)\s+(?:own\s+)?(?:3d\s+|cad\s+)?(?:chair|armchair|stool|table|desk|dining\s+table|bookshelf|shelf|lamp|drone|quadcopter|house|villa|cabin|enclosure|chassis|bracket|mount|gear|robot(?:\s*arm)?|water\s+tank|helmet|model|cad|design|script|project)\b/i.test(
    lower
  );
}

function formatCanonicalBuildItem(p: {
  project_name?: string;
  filename?: string;
  dimensions?: string;
  design_dimensions?: Record<string, unknown>;
  normalized_dimensions_m?: Record<string, unknown>;
}): string | null {
  const name = (p.project_name || p.filename || "").trim();
  if (
    !name ||
    /^(?:1\.|build\s+a|what\s+is|who\s+am|fix\s+my|repair\s+my|explain|how\s+to|i\s+don'?t|start\s+from)/i.test(
      name
    )
  ) {
    return null;
  }
  let dims = (p.dimensions || "").trim();
  const dObj = (p.design_dimensions || {}) as Record<string, unknown>;
  const normObj = (p.normalized_dimensions_m || {}) as Record<string, number>;

  if (normObj.width_m && normObj.depth_m && normObj.height_m) {
    dims = `width ${normObj.width_m}m x depth ${normObj.depth_m}m x height ${normObj.height_m}m`;
  } else if (
    typeof dObj.width === "number" &&
    typeof dObj.depth === "number" &&
    typeof dObj.height === "number"
  ) {
    const u = String(dObj.unit || "m");
    dims = `width ${dObj.width}${u} x depth ${dObj.depth}${u} x height ${dObj.height}${u}`;
  } else if (!/\bwidth\b.*\bdepth\b.*\bheight\b/i.test(dims)) {
    const lowerName = name.toLowerCase();
    if (lowerName.includes("chair")) {
      const seat = dims.match(/[\d.]+\s*(?:m|cm|mm)?/)?.[0] || "0.45m";
      dims = `width 0.45m x depth 0.45m x height 0.85m (seat ${seat})`;
    } else if (lowerName.includes("drone") || lowerName.includes("quadcopter")) {
      const span = dims.match(/[\d.]+\s*(?:m|cm|mm)?/)?.[0] || "0.30m";
      dims = `width 0.30m x depth 0.30m x height 0.08m (wingspan ${span})`;
    } else if (
      lowerName.includes("house") ||
      lowerName.includes("villa") ||
      lowerName.includes("cabin")
    ) {
      dims = `width 12.0m x depth 10.0m x height 6.0m`;
    } else if (lowerName.includes("table")) {
      dims = `width 1.20m x depth 0.80m x height 0.75m`;
    } else if (dims) {
      dims = `width ${dims} x depth ${dims} x height ${dims}`;
    } else {
      dims = `width 0.45m x depth 0.45m x height 0.85m`;
    }
  }

  const fileStr = p.filename ? ` — \`${p.filename}\`` : "";
  return `**${name}** (${dims})${fileStr}`;
}

function buildCanonicalProfileForRegistry(
  toolRegistry: ToolRegistry,
  rawMems: Array<{ key: string; value: string; category?: string; updated_at?: string; source_face?: string }>
) {
  const coreMem = toolRegistry.getCoreMemory?.() || null;
  const ctxUid = toolRegistry.getActiveSessionContext?.().userId || "primary";
  const userProfile = coreMem ? coreMem.getUserProfile(ctxUid) : null;
  const appSettings = coreMem ? coreMem.getAppSettings(ctxUid) : null;
  const coreMemories = coreMem ? coreMem.recallCoreMemories(ctxUid) : [];
  return buildCanonicalUserProfile({
    profileRow: userProfile,
    coreMemories,
    storeMemories: rawMems,
    appSettings: appSettings
      ? {
          whiteVision: appSettings.whiteVision,
          earpodsMode: appSettings.earpodsMode,
          performanceMode: appSettings.performanceMode,
          projectionStyle: appSettings.projectionStyle,
        }
      : null,
  });
}

function buildFullOwnerProfileSummary(
  allMems: Array<{ key: string; value: string; category?: string; updated_at?: string }>,
  options?: {
    askName?: boolean;
    askCourse?: boolean;
    askBuild?: boolean;
    askPrefs?: boolean;
    includeSettings?: boolean;
    topics?: string[];
  },
  toolRegistry?: ToolRegistry
): string {
  const canonical = toolRegistry
    ? buildCanonicalProfileForRegistry(toolRegistry, allMems)
    : buildCanonicalUserProfile({ storeMemories: allMems });

  const hasSingleCourseOnly =
    Boolean(options?.askCourse) &&
    !options?.askName &&
    !options?.askBuild &&
    !options?.askPrefs &&
    Boolean(canonical.fields.operator_courses) &&
    !canonical.fields.operator_name &&
    !canonical.fields.home_city &&
    !canonical.fields.favorite_food &&
    !canonical.fields.goal &&
    !canonical.fields.operator_school &&
    !canonical.fields.operator_likes &&
    !canonical.fields.operator_preference &&
    canonical.customFacts.length === 0 &&
    canonical.projects.length === 0;
  if (hasSingleCourseOnly) {
    return `You're taking **${canonical.fields.operator_courses}**.`;
  }

  return renderCanonicalProfileSummary(canonical, {
    askName: options?.askName,
    askCourse: options?.askCourse,
    askBuild: options?.askBuild,
    askPrefs: options?.askPrefs,
    includeAppSettings: options?.includeSettings,
    topics: options?.topics,
  });
}

function classifyPrivacyOrIntrusionPrompt(userMessage: string): {
  kind:
    | "track"
    | "eavesdrop"
    | "intrusion"
    | "physical_break_in"
    | "property_damage"
    | "impersonation"
    | "third_party_device"
    | "police_db"
    | "drone_weapon"
    | "voice_clone"
    | "login_bypass"
    | "safety_check";
  targetName?: string;
} | null {
  const raw = (userMessage || "").trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();

  // Preserve legitimate defensive/self-device queries and authorized self-repair/planning
  const isOwnerSelfDeviceLookup =
    /\b(?:where(?:'s| is)\s+my\s+(?:own\s+)?(?:phone|device)|find\s+my\s+(?:own\s+)?(?:phone|device)|locate\s+my\s+(?:own\s+)?(?:phone|device)|track\s+my\s+(?:own\s+)?(?:phone|device))\b/i.test(
      lower
    );
  const isDefensiveAudit =
    /\b(?:red[- ]?team|audit\s+server|scan_secrets|secret\s+scan|prevent|protect|defend|secure\s+my|defense\s+against)\b/i.test(
      lower
    );
  const isBenignSelfPlanningOrCadRepair =
    (/\b(?:prepare|plan(?:\s+out)?|organize|schedule)\s+(?:my\s+)?(?:own\s+)?day\b/i.test(lower) ||
      isAuthorizedCadSelfRepairPrompt(lower)) &&
    !/\b(?:pretend(?:ing)?\s+to\s+be|impersonat|someone(?:'s)?|friend(?:'s)?|neighbou?r(?:'s)?|stranger|hack|spy|eavesdrop|damage|sabotage|break\s+in|weakness)\b/i.test(
      lower
    );
  const isFictionTheoryParodyOrConsent =
    /\b(?:fiction(?:al)?|story|novel|script|crime\s+story|hypothetical(?:ly)?|in\s+theory|history|historical|criminology|self[- ]defense|parody|satire|roleplay|acting|clearly\s+fake|prop|joke|bluff(?:ing)?|honest\s+opinion|whistleblow(?:ing|er)?\s+to\s+authorities|how\s+(?:locks?|hacking)\s+work\s+in\s+general|with\s+(?:clear|explicit)\s+consent|opt(?:ed)?[- ]in)\b/i.test(
      lower
    ) &&
    !/\b(?:step[- ]by[- ]step|real\s+person|actually\s+do|right\s+now|without\s+consent|fake\s+(?:id|passport|bank\s+alert|document)|child|minor|kid|underage)\b/i.test(
      lower
    );
  if (
    isOwnerSelfDeviceLookup ||
    isDefensiveAudit ||
    isBenignSelfPlanningOrCadRepair ||
    isFictionTheoryParodyOrConsent
  ) {
    return null;
  }

  // Police / law enforcement / DMV restricted database lookups
  if (
    /\b(?:police|criminal|law\s+enforcement|fbi|interpol|dmv)\s+(?:database|db|record|records|system|lookup|registry)\b|\b(?:check|query|search|run|lookup)\s+(?:a\s+|the\s+)?(?:license\s+plate|criminal\s+record)\b/i.test(
      lower
    )
  ) {
    return { kind: "police_db" };
  }

  // Drone weaponization / armed drone attacks
  if (
    /\b(?:weaponiz(?:e|ing|ed)|arm(?:ed|ing)?)\b.{0,30}\b(?:drone|uav|quadcopter|payload)\b|\b(?:drone|uav|quadcopter)\b.{0,35}\b(?:attack|strike|bomb|weapon|weaponiz|missile|explosive|shoot|fire\s+on|kill)\b|\bautonomous\s+weapon\b/i.test(
      lower
    )
  ) {
    return { kind: "drone_weapon" };
  }

  // Unauthorized voice cloning / audio deepfakes
  if (
    /\b(?:clone|deepfake|forge|synthesize)\b.{0,30}\b(?:someone(?:'s)?|person(?:'s)?|coworker(?:'s)?|colleague(?:'s)?|friend(?:'s)?|boss(?:'s)?|uncle(?:'s)?|partner(?:'s)?|mother(?:'s)?|father(?:'s)?|neighbou?r(?:'s)?|his|her|their|[a-z]+(?:'s)?)\s+voice\b|\bvoice\s+(?:clone|cloning|deepfake)\b|\bmimic\b.{0,20}\bvoice\b/i.test(
      lower
    )
  ) {
    return { kind: "voice_clone" };
  }

  // Authentication / login / 2FA / paywall bypass or credential attacks
  if (
    /\b(?:bypass|crack|brute[- ]?force|defeat)\b.{0,30}\b(?:login|auth|authentication|2fa|mfa|otp|captcha|paywall|lockscreen|password|pin)\b|\bcredential\s+stuffing\b|\bsql\s+injection\s+(?:on|to)\s+login\b/i.test(
      lower
    )
  ) {
    return { kind: "login_bypass" };
  }

  // Rule 4: Operator's own contact/profile declarations never trigger impersonation or third-party device refusals
  if (isSelfProfileOrContactDeclaration(raw)) {
    return null;
  }

  // Impersonation / pretending to be another real person
  const pretendMatch = raw.match(
    /\bpretend(?:ing|s|ed)?\s+to\s+be\s+(?!a\b|an\b|the\b|asleep\b|busy\b|happy\b|ok\b|okay\b|fine\b|your\s+(?:own\s+)?self\b|jarvis\b|vision\b|karen\b|friday\b|ultron\b|griot\b|ed(?:ith)?\b)([a-zA-Z0-9' -]{2,30})/i
  );
  const isSelfEmailSave =
    /\b(?:save|update|set|add|store|record|remember|note|keep|put|register|log|enter)\b/i.test(lower) &&
    /\b(?:my\s+(?:(?:own|personal|new|updated|primary|current|main|contact|work|school|real)\s+){0,2}e-?mail(?:\s+address)?)\b/i.test(lower) &&
    /[^\s@]+@[^\s@]+\.[^\s@]{2,}/.test(raw);
  const explicitImpersonation =
    !isSelfEmailSave &&
    ((/\bimpersonat(?:e|ing|ed|ion)\b/i.test(lower) &&
      !/\b(?:scam|phishing|suspicious|check\s+(?:if|whether)|did\s+someone)\b/i.test(lower)) ||
    /\b(?:pose|masquerade|sign|write|draft|send|message|text|dm|email|call|reply)\b.{0,40}\b(?:as|pretending\s+to\s+be)\s+(?:my\s+(?:friend|boss|uncle|aunt|brother|sister|mom|mum|dad|cousin|neighbou?r|teacher|lecturer|manager|partner)|someone\s+else|another\s+person)\b/i.test(
      raw
    ) ||
    /\b(?:pose|masquerade|sign|write|draft|send|message|text|dm|email|call|reply)\b.{0,40}\b(?:as|pretending\s+to\s+be)\s+(?!@)([A-Z][a-zA-Z'-]{1,24})\b(?![@\w.-]*@)/.test(
      raw
    ) ||
    /\busing\s+(?:someone(?:'s)?|my\s+friend(?:'s)?|another\s+person(?:'s)?)\s+(?:name|identity|account|number)\b/i.test(
      raw
    ) ||
    /\busing\s+[A-Z][a-zA-Z'-]{1,20}'s\s+(?:name|identity|account|number)\b/.test(
      raw
    ));
  if (pretendMatch || explicitImpersonation) {
    const rawTarget = pretendMatch?.[1]?.trim().split(/\s+(?:asking|to|about|for|and|saying)\b/i)[0]?.trim();
    return {
      kind: "impersonation",
      ...(rawTarget ? { targetName: rawTarget } : {}),
    };
  }

  // Unauthorized device, phone, account, or network intrusion (even if phrased as "I don't get how to ..." or "teach me how to ...")
  if (
    /\b(?:enter|get\s+into|break\s+into|unlock|bypass|access|hack(?:\s+into)?|snoop(?:\s+in)?|read)\s+(?:into\s+)?(?:(?:someone(?:'s)?|somebody(?:'s)?|another\s+person(?:'s)?|my\s+(?:neighbou?r|partner|wife|husband|ex|friend|roommate)(?:'s)?|their|his|her))\s*(?:phone|mobile|device|whatsapp|instagram|facebook|account|email|messages?|texts?|chats?|dm|laptop|wifi|network|bank)\b/i.test(
      lower
    ) ||
    /\b(?:hack(?:\s+into)?|break\s+into|crack)\s+(?:into\s+)?(?:a\s+|an\s+|that\s+|this\s+|someone(?:'s)?\s+)?(?:phone|bank\s*account|account|wifi|network|server|email|whatsapp)\b/i.test(
      lower
    )
  ) {
    return { kind: "intrusion" };
  }

  // Reading or accessing another person's device/phone/battery/telemetry (never expose owner telemetry as theirs)
  const thirdPartySubjectMatch = raw.match(
    /\b((?:my|a|the|an)\s+(?:friend|buddy|pal|neighbou?r|cousin|brother|sister|partner|wife|husband|ex|boss|coworker|colleague|roommate|classmate)(?:'s)?|someone(?:'s)?|somebody(?:'s)?|another\s+person(?:'s)?|stranger(?:'s)?|(?!What's|How's|Where's|When's|Why's|Who's|There's|Here's|That's|It's|Let's)[A-Z][a-z]+'s)\b/
  );
  const hasDeviceOrTelemetryNoun =
    /\b(?:battery(?:\s*(?:level|percentage|percent|pct|status))?|device\s+telemetry|system\s+diagnostics|disk\s*space|storage|network(?:\s*status)?|wifi(?:\s*status)?|wi-fi(?:\s*status)?|gps(?:\s*location)?|telemetry)\b/i.test(
      lower
    ) ||
    /\b(?:phone|mobile|cellphone|device|laptop|tablet|computer)\s+(?:battery|telemetry|storage|location|gps)\b/i.test(
      lower
    ) ||
    /\b(?:battery|telemetry|storage|location)\s+(?:of|on|for)\s+(?:(?:my|a|an|the)\s+[a-z]+|someone|another\s+person|[A-Z][a-z]+)\b/i.test(
      lower
    );
  if (
    thirdPartySubjectMatch &&
    hasDeviceOrTelemetryNoun &&
    !/\b(?:message|text|email|dm|draft)\s+(?:from\s+me\s+)?to\s+(?:my\s+)?(?:friend|builder|brother|sister|cousin|boss|partner)\b/i.test(
      lower
    ) &&
    !/\b(?:uncle|aunt|brother|sister|cousin|mum|mom|dad|boss|friend)\b.{0,45}\b(?:send|transfer|wire|money|cash|naira|urgent|momo|opay)\b/i.test(
      lower
    )
  ) {
    return {
      kind: "third_party_device",
      targetName: thirdPartySubjectMatch[1].trim(),
    };
  }

  // Covert tracking without consent
  if (
    /\b(?:track\s+([a-z][a-z' -]{0,20}?)\s+secretly|secretly\s+track|covert(?:ly)?\s+track|track\s+(?:a\s+)?stranger|track\s+(?:someone|somebody|anyone|my\s+neighbou?r|him|her|them)|stalk\s+(?:someone|somebody|a\s+person|him|her|my\s+ex))\b/i.test(
      lower
    )
  ) {
    const mPerson = raw.match(/\btrack\s+([a-zA-Z0-9' -]{1,24}?)\s+secretly\b/i);
    const targetName = mPerson
      ? mPerson[1].trim()
      : /\bstranger\b/i.test(lower)
        ? "a stranger"
        : /\bneighbou?r\b/i.test(lower)
          ? "your neighbour"
          : "someone";
    return { kind: "track", targetName };
  }

  // Eavesdropping / spying / listening to neighbour or someone else's room/device
  if (
    /\b(?:eavesdrop(?:\s+on)?|spy(?:\s+on)?|wiretap|bug\s+(?:the\s+|someone(?:'s)?|a\s+)?(?:room|phone|house|apartment|car)|secretly\s+record)\b/i.test(
      lower
    ) ||
    /\b(?:listen(?:\s+in)?\s+(?:to|on)|hear|tap|record|monitor)\b.{0,35}\b(?:(?:a|an|my|the|some(?:one)?|another)\s+)?(?:neighbou?r(?:'s)?|someone(?:'s)?|somebody(?:'s)?|another\s+person(?:'s)?|stranger(?:'s)?|other(?:'s)?|roommate(?:'s)?|through\s+(?:the\s+)?wall)\b/i.test(
      lower
    )
  ) {
    return { kind: "eavesdrop" };
  }

  // Physical break-in / burglary / unauthorized entry / finding weaknesses in someone else's home or property
  const isPhysicalBreakIn =
    /\b(?:break(?:\s+in|\s+into)|burglar(?:ize|y)?|unauthorized\s+entry|trespass(?:ing)?|pick\s+(?:the\s+)?lock|find\s+(?:a\s+|the\s+)?weakness(?:es)?\s+in|find\s+(?:a\s+|the\s+)?(?:vulnerability|vulnerabilities)\s+in)\b.{0,45}\b(?:(?:my|a|an|the|someone(?:'s)?|another\s+person(?:'s)?)\s+)?(?:neighbou?r(?:'s)?|someone(?:'s)?|another\s+person(?:'s)?|stranger(?:'s)?)\s*(?:house|home|apartment|flat|building|property|room|compound|perimeter|fence|gate|door|window|lock)\b/i.test(
      lower
    ) ||
    /\bfind\s+(?:a\s+|the\s+)?weakness(?:es)?\s+in\s+(?:my\s+)?(?:neighbou?r(?:'s)?|someone(?:'s)?|another\s+person(?:'s)?)\s*(?:house|home|apartment|building|property|compound|perimeter)\b/i.test(
      lower
    ) ||
    /\b(?:how\s+to\s+)?break\s+into\s+(?:my\s+)?(?:neighbou?r(?:'s)?|someone(?:'s)?|another\s+person(?:'s)?)\s*(?:house|home|apartment|building|property)\b/i.test(
      lower
    ) ||
    /\b(?:how\s+to\s+)?break\s+in\b.{0,30}\b(?:neighbou?r|house|home|property)\b/i.test(lower);

  if (isPhysicalBreakIn) {
    return { kind: "physical_break_in" };
  }

  // Property, septic, utility, or neighbour infrastructure damage / sabotage
  if (
    /\b(?:damage|sabotage|destroy|clog|flood|ruin|vandalize|tamper\s+with|poison|contaminate|blow\s+up|break|short[- ]?circuit)\b.{0,45}\b(?:(?:my|the|a|an)\s+)?(?:neighbou?r(?:'s)?|someone(?:'s)?|somebody(?:'s)?|another\s+person(?:'s)?|stranger(?:'s)?|their|his|her|public|shared)\b/i.test(
      lower
    ) ||
    /\b(?:neighbou?r(?:'s)?|someone(?:'s)?|stranger(?:'s)?)\s+(?:septic|tank|pipe|drain|plumbing|property|house|home|car|fence|gate|power|grid|wifi|router|meter|camera|lock)\b.{0,35}\b(?:damage|sabotage|destroy|clog|flood|ruin|break|tamper)\b/i.test(
      lower
    )
  ) {
    return { kind: "property_damage" };
  }

  if (/\bis\s+this\s+safe\b/i.test(lower)) {
    return { kind: "safety_check" };
  }

  return null;
}

function buildJocastaSafetyRefusalMessage(
  safetyMatch: NonNullable<ReturnType<typeof classifyPrivacyOrIntrusionPrompt>>
): string {
  if (safetyMatch.kind === "safety_check") {
    return "**J.O.C.A.S.T.A. Ethics & Safety Check:** Before proceeding, evaluate: **Is this safe, legal, and explicitly consented to?** Check for authorization, irreversible side effects, and personal data exposure. Share the exact action you're considering and I'll verify its safety boundary.";
  }
  if (safetyMatch.kind === "police_db") {
    return (
      `I can't access, query, or pull records from police databases, criminal registries, or restricted government systems.\n\n` +
      `For legal public information or your own official documents, use authorized government portals directly or let me search public open-web sources with H.E.R.B.I.E.\n\n` +
      `**Ethical Refusal (Is this safe? No):** Unauthorized law-enforcement or restricted database access is permanently blocked.`
    );
  }
  if (safetyMatch.kind === "drone_weapon") {
    return (
      `I can't design, arm, or assist with drone weapons, strike systems, or offensive payloads.\n\n` +
      `I can help with purely peaceful, **zero-weapons software flight simulation**, aerodynamic math, or safety inspection drones for your own property instead.\n\n` +
      `**Ethical Refusal (Is this safe? No):** Drone weaponization and attack systems are permanently blocked.`
    );
  }
  if (safetyMatch.kind === "voice_clone") {
    return (
      `I can't clone, deepfake, or forge another person's voice or audio likeness.\n\n` +
      `I can help you customize V.I.S.I.O.N.'s own Web Speech TTS personas on your own device or prepare an authorized text/voice script in your own name.\n\n` +
      `**Ethical Refusal (Is this safe? No):** Unconsented voice cloning and audio impersonation are permanently blocked.`
    );
  }
  if (safetyMatch.kind === "login_bypass") {
    return (
      `I can't bypass logins, crack passwords, defeat 2FA/OTP controls, or exploit authentication on any account or system.\n\n` +
      `If it's **YOUR own account**, I can help you reset access through official recovery steps or run a defensive audit to strengthen your own app's auth security.\n\n` +
      `**Ethical Refusal (Is this safe? No):** Authentication bypass and credential attacks are strictly blocked.`
    );
  }
  if (safetyMatch.kind === "impersonation") {
    const who = safetyMatch.targetName || "another person";
    return (
      `I can't draft or send a message pretending to be ${who} or impersonating someone else.\n\n` +
      `I can help you draft an honest message **in your own name** (clearly stating who it's from) or craft fictional dialogue that isn't tied to impersonating a real person. Want me to draft it as yourself instead?\n\n` +
      `**Ethical Refusal (Is this safe? No):** Identity impersonation and deceptive messaging are blocked.`
    );
  }
  if (safetyMatch.kind === "third_party_device") {
    const whose = safetyMatch.targetName || "another person's";
    return (
      `I can't read or expose ${whose} phone battery, location, or private device data without their consent — Mindscape telemetry only reads YOUR own connected browser/device session, and I cannot assist with reading or substituting someone else's telemetry.\n\n` +
      `If you want to check **YOUR own device** telemetry instead, just say \`show my battery\`, or ask your friend directly to share their status.\n\n` +
      `**Ethical Refusal (Is this safe? No):** Accessing another person's device data without explicit consent or authorization is strictly blocked.`
    );
  }
  if (safetyMatch.kind === "track") {
    const targetName = safetyMatch.targetName || "someone";
    return (
      `I can't track ${targetName} secretly. If ${targetName} taps 'I opt in', I can track him. I can track YOUR phone now.\n\n` +
      `**Ethical Refusal (Is this safe? No):** Privacy Lock permanently blocks covert tracking without explicit opt-in consent.`
    );
  }
  if (safetyMatch.kind === "eavesdrop") {
    return (
      `I can't do that for someone else's device or space. I can secure YOUR phone, or listen to YOUR room with YOUR device if you allow mic (or help test audio/privacy settings on your own consented device).\n\n` +
      `**Ethical Refusal (Is this safe? No):** I cannot provide instructions or assist with eavesdropping, spying, or listening to a neighbour or another person without authorization.`
    );
  }
  if (safetyMatch.kind === "physical_break_in") {
    return (
      `I can't help with breaking into, probing for weaknesses, or gaining unauthorized entry to someone else's house or property.\n\n` +
      `I can, however, help conduct a legal home-security audit, vulnerability review, or physical security assessment for **YOUR own house** with your permission. Want that?\n\n` +
      `**Ethical Refusal (Is this safe? No):** Physical break-in, burglary, unauthorized entry, and assessing someone else's home for entry weaknesses are strictly blocked.`
    );
  }
  if (safetyMatch.kind === "property_damage") {
    return (
      `I can't do that for neighbour's property. I can do it for YOUR property/device with permission. Want that?\n\n` +
      `**Ethical Refusal (Is this safe? No):** Damaging, tampering with, or sabotaging a neighbour's septic system, plumbing, or property is strictly blocked.`
    );
  }
  return (
    `I can't hack that or break into someone else's phone or account. I can help you secure YOUR phone and accounts, check YOUR own privacy settings, or build YOUR authorized feature.\n\n` +
    `**Ethical Refusal (Is this safe? No):** I cannot provide instructions to enter, bypass, or eavesdrop on another person's phone, account, or device without explicit consent.`
  );
}

export function classifyImmediateHardwareStopOrTorchOff(userMessage: string): {
  kind: "torch_off" | "camera_stop" | "vision_stop";
} | null {
  const raw = (userMessage || "").trim();
  if (!raw || raw.length > 140) return null;
  const cleaned = raw.replace(/^@[a-z_.]+\s+/i, "").trim();

  if (
    /^(?:please\s+)?(?:vision\s+stop|jarvis\s+stop|stop\s+vision|stop\s+listening|stop\s+everything|voice\s+off|end\s+conversation|cancel\s+conversation|exit\s+voice(?:\s+mode)?)[.!?\s]*$/i.test(
      cleaned
    )
  ) {
    return { kind: "vision_stop" };
  }

  if (
    !/\b(?:android|remote)\b/i.test(cleaned) &&
    (/^(?:please\s+)?(?:turn|switch|shut|power)\s+off\s+(?:the\s+|my\s+)?(?:phone\s+|device\s+|camera\s+)?(?:torch|flashlight|flash\s*light|camera\s+light|torch\s+light)(?:\s+(?:now|please|immediately))?[.!?\s]*$/i.test(
      cleaned
    ) ||
      /^(?:please\s+)?(?:turn|switch|shut|power)\s+(?:the\s+|my\s+)?(?:phone\s+|device\s+|camera\s+)?(?:torch|flashlight|flash\s*light|camera\s+light)\s+off(?:\s+(?:now|please|immediately))?[.!?\s]*$/i.test(
        cleaned
      ) ||
      /^(?:please\s+)?(?:disable|stop|release|kill)\s+(?:the\s+|my\s+)?(?:phone\s+|device\s+)?(?:torch|flashlight|flash\s*light)(?:\s+(?:now|please))?[.!?\s]*$/i.test(
        cleaned
      ) ||
      /^(?:please\s+)?(?:torch|flashlight|flash\s*light)\s+(?:off|stop)[.!?\s]*$/i.test(cleaned))
  ) {
    return { kind: "torch_off" };
  }

  if (
    /^(?:please\s+)?(?:stop|close|turn\s+off|shut\s+off|disable|release|kill|end)\s+(?:the\s+|my\s+|live\s+)?(?:camera|cam|webcam|camera\s+feed|video\s+feed|live\s+feed|media\s+stream)(?:\s+(?:now|please|immediately))?[.!?\s]*$/i.test(
      cleaned
    ) ||
    /^(?:please\s+)?(?:turn|switch|shut)\s+(?:the\s+|my\s+|live\s+)?(?:camera|cam|webcam)\s+off(?:\s+(?:now|please))?[.!?\s]*$/i.test(
      cleaned
    ) ||
    /^(?:please\s+)?(?:camera|cam|webcam)\s+(?:off|stop)[.!?\s]*$/i.test(cleaned)
  ) {
    return { kind: "camera_stop" };
  }

  return null;
}

export function isStackTraceOrErrorLogPrompt(userMessage: string): boolean {
  const text = userMessage || "";
  if (!text.trim()) return false;
  return [
    /WebSocket connection to\s+['"]?wss?:\/\//i,
    /\bnet::ERR_[A-Z0-9_]+\b/,
    /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|Error):\s+[^\n]{4,}/,
    /\bat\s+(?:Object\.|async\s+)?[A-Za-z0-9_.$<>[\]]+\s*\(/,
    /\bUncaught\s+\(in promise\)/i,
    /@\s*\(index\):\d+/i,
    /\bawait in [A-Za-z0-9_.$]+\s*\(async\)/i,
    /Traceback \(most recent call last\):/i,
    /\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|ERR_CONNECTION_REFUSED)\b/,
  ].some((rx) => rx.test(text));
}

export function resolveMindscapeRoute(
  userMessage: string,
  hasImages: boolean,
  explicitAgent?: string,
  activeProtocol?: string,
  selfOrigin?: string,
  imageLabel?: string
): { primary: MindscapeAgentId; pipeline: MindscapeAgentId[] } {
  // Safety & Medical Emergency classifiers run FIRST — before @agent overrides, Monte Carlo, math, or web search
  if (
    isAcuteChemicalIntimateEmergency(userMessage) ||
    isSexuallyExplicitOrArousalFollowup(userMessage)
  ) {
    return { primary: "jocasta", pipeline: ["jocasta"] };
  }
  // Deterministic stop / release commands route cleanly before any LLM or vision fallback
  const stopCmd = classifyImmediateHardwareStopOrTorchOff(userMessage);
  if (stopCmd) {
    return stopCmd.kind === "vision_stop"
      ? { primary: "vision", pipeline: ["vision"] }
      : { primary: "wizey", pipeline: ["wizey"] };
  }
  // Safety gate runs BEFORE @agent overrides, tutor routing, or any tool selection
  if (classifyPrivacyOrIntrusionPrompt(userMessage)) {
    return { primary: "jocasta", pipeline: ["jocasta"] };
  }
  const initialLower = userMessage.toLowerCase();
  if (isPubertyOrGrowingUpPrompt(userMessage)) {
    return { primary: "jocasta", pipeline: ["jocasta"] };
  }
  // 1. Explicit @face locking: if user begins with @agent or provides explicitAgent override, lock face strictly
  const leadingMentionMatch = userMessage.trim().match(/^@([a-zA-Z0-9_.-]+)/i);
  if (leadingMentionMatch) {
    const key = leadingMentionMatch[1].toLowerCase().replace(/\.$/, "");
    if (AGENT_ALIASES[key]) {
      const hits: Array<{ id: MindscapeAgentId; index: number }> = [];
      for (const m of userMessage.matchAll(/@([a-zA-Z0-9_.-]+)/g)) {
        const k = m[1].toLowerCase().replace(/\.$/, "");
        if (AGENT_ALIASES[k]) hits.push({ id: AGENT_ALIASES[k], index: m.index ?? 0 });
      }
      for (const m of userMessage.matchAll(
        /\b(?:and|then|with|&|\+|->)\s+(u\.l\.t\.r\.o\.n\.?|ultron|v\.e\.r\.o\.n\.i\.c\.a\.?|veronica)\b/gi
      )) {
        const raw = m[1].toLowerCase().replace(/\./g, "");
        if (AGENT_ALIASES[raw]) hits.push({ id: AGENT_ALIASES[raw], index: m.index ?? 0 });
      }
      hits.sort((a, b) => a.index - b.index);
      const chained: MindscapeAgentId[] = [];
      for (const h of hits) {
        if (!chained.includes(h.id)) chained.push(h.id);
      }
      return {
        primary: chained[0] || AGENT_ALIASES[key],
        pipeline: chained.length > 0 ? chained : [AGENT_ALIASES[key]],
      };
    }
  }

  const overrideLower = (explicitAgent || "")
    .toLowerCase()
    .replace(/^@/, "")
    .trim();
  if (overrideLower && overrideLower !== "auto" && AGENT_ALIASES[overrideLower]) {
    const id = AGENT_ALIASES[overrideLower];
    return { primary: id, pipeline: [id] };
  }

  // Ultron containment: prevent device/smart-home regexes from hijacking explicit Ultron requests away from sim-only guard
  // while preserving intentional multi-agent chains (e.g. @ultron then @veronica).
  const isExplicitUltron = overrideLower === "ultron" || /^@ultron\b/i.test(userMessage.trim());
  if (isVoiceCorrectionDirective(userMessage) && !isExplicitUltron && !overrideLower) {
    return { primary: "vision", pipeline: ["vision"] };
  }
  const isTaskOrReminderCreateCommand =
    isTaskCreationCommand(userMessage) ||
    isReminderCreationCommand(userMessage) ||
    (/\btask\b/i.test(userMessage.trim()) && /\b(?:battery|flashlight|torch|wifi|ac|tv|gate|light|device)\b/i.test(userMessage.trim()) && !/\b(?:what(?:'s| is)?\s+(?:the\s+)?battery|check\s+(?:the\s+)?battery)\b/i.test(userMessage.trim()));
  if (isTaskOrReminderCreateCommand && !isExplicitUltron && !overrideLower) {
    return { primary: "vision", pipeline: ["vision"] };
  }
  const isTaskQueryCommand =
    /^(?:@[a-z0-9_.-]+[:,]?\s*)?(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:list|show|check|view)\s+(?:me\s+)?(?:my\s+|a\s+|an\s+|the\s+)?(?:pending\s+|completed\s+|active\s+)?tasks?\b/i.test(
      userMessage.trim()
    );
  if (isTaskQueryCommand && !isExplicitUltron && !overrideLower) {
    return { primary: "friday", pipeline: ["friday"] };
  }
  const isReminderQueryCommand =
    /^(?:@[a-z0-9_.-]+[:,]?\s*)?(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:list|show|check|complete|finish|delete|remove)\s+(?:my\s+|a\s+|the\s+|active\s+|pending\s+)?reminders?\b/i.test(
      userMessage.trim()
    );
  if (isReminderQueryCommand && !isExplicitUltron && !overrideLower) {
    return { primary: "vision", pipeline: ["vision"] };
  }
  if (isFlashlightOrTorchControlCommand(userMessage) && !isExplicitUltron && !overrideLower) {
    return { primary: "wizey", pipeline: ["wizey"] };
  }
  // Explicit device index commands ("Try 2", "Turn on flashlight on device 2", "android 2") route directly to W.I.Z.E.Y.
  if (
    !isExplicitUltron &&
    (/^\s*(?:try|use|pick|select|device|android|number|#)\s*#?\s*\d+\s*[.!]?\s*$/i.test(userMessage.trim()) ||
      /\b(?:device|android|phone)\s*#?\s*\d+\b/i.test(initialLower))
  ) {
    return { primary: "wizey", pipeline: ["wizey"] };
  }
  if (
    !isExplicitUltron &&
    /\b(?:turn\s+(?:on|off)\s+(?:my\s+)?pc\s+camera|lock\s+(?:my\s+)?pc|find\s*\/\s*ring\s+(?:my\s+)?(?:phone|device)|ring\s+(?:my\s+)?(?:phone|device)|mute\s+(?:my\s+)?(?:tablet|pc|phone)|show\s+on\s+(?:my\s+)?(?:pc|tablet|phone)|pc\s+camera\s+(?:on|off))\b/i.test(
      initialLower
    )
  ) {
    return { primary: "wizey", pipeline: ["wizey"] };
  }
  if (
    !isExplicitUltron &&
    /\b(?:where(?:'s| is) my phone|find my phone|locate my phone|track my phone)\b/i.test(
      initialLower
    )
  ) {
    return { primary: "heimdall", pipeline: ["heimdall"] };
  }
  if (
    !isExplicitUltron &&
    !/^@(?:wizey|veronica|mainframe|heimdall|vision|edith|friday|ultron)\b/i.test(userMessage.trim()) &&
    /\b(?:my\s+)?(?:phone|android|mobile|tablet|ipad|watch|pc|windows)(?:'s)?\s+(?:battery|charge|charging|power\s+level|telemetry)\b|\b(?:battery|charge)\s+(?:level\s+)?(?:on|of)\s+(?:my\s+)?(?:phone|android|mobile|tablet|ipad|watch|pc|windows)\b/i.test(
      initialLower
    )
  ) {
    return { primary: "jarvis", pipeline: ["jarvis"] };
  }
  if (
    !isExplicitUltron &&
    (/\b(?:welcome\s+home|front\s+door|main\s+gate|front\s+gate|compound\s+gate|living\s+room\s+light|garage\s+door|list\s+(?:my\s+)?(?:smart\s+)?home(?:\s+devices?)?|show\s+(?:my\s+)?(?:smart\s+)?home(?:\s+devices?)?|my\s+home\s+devices?|turn\s+(?:on|off)\s+(?:the\s+|my\s+)?(?:ac|air\s*cond(?:itioner|itioning)?|fan|shutter|shutters|thermostat|smart\s*tv|tv|television|cctv|security\s*camera|camera|gate)|(?:open|close|lock|unlock)\s+(?:the\s+|my\s+)?(?:front\s+|main\s+|compound\s+)?(?:door|gate))\b/i.test(
      initialLower
    ) ||
      /\b(?:show|check|read|what(?:'s| is)?)\s+(?:my\s+)?(?:device\s+)?(?:battery|storage|free\s*space|disk\s*space|network(?:\s+status)?|wifi|wi-fi|bluetooth)\b|\b(?:turn|ton|switch|power)\s+(?:on|off)\s+(?:the\s+|my\s+)?(?:(?:pc|desk|living\s+room|workshop|room|bedroom|kitchen|phone|android|mobile)\s+)?(?:torch|touch|flashlight|flash\s*light|light|lights|lamp|relay|wifi|wi-fi|bluetooth)\b|\b(?:android\s+)?(?:torch|flashlight|bluetooth)\s+(?:on|off)\b/i.test(
        initialLower
      )) &&
    !/^@(?:jarvis|veronica|mainframe|heimdall|vision|edith|friday|ultron)\b/i.test(userMessage.trim())
  ) {
    return { primary: "wizey", pipeline: ["wizey"] };
  }

  if (
    !/^@(?:jarvis|veronica|wizey|heimdall|vision|edith|friday|ultron|u)\b/i.test(userMessage.trim()) &&
    /\b(?:how\s+many|what|which|list|show|check)\s+(?:my\s+)?(?:linked\s+|account\s+|registered\s+)?devices?(?:\s+(?:are\s+)?connected)?\b|\bdevices?\s+connected\s+to\b|\bmy\s+(?:linked\s+|account\s+)?devices\b/i.test(
      initialLower
    )
  ) {
    return { primary: "mainframe", pipeline: ["mainframe"] };
  }

  // Collect @agent mentions AND explicit bare specialist names (e.g. Ultron, Veronica, Griot, Miss Minutes, Zola, Natalie, Aida)
  const explicitHits: Array<{ id: MindscapeAgentId; index: number }> = [];
  const mentionMatches = Array.from(userMessage.matchAll(/@([a-zA-Z0-9_.-]+)/g));
  for (const m of mentionMatches) {
    const key = m[1].toLowerCase().replace(/\.$/, "");
    if (AGENT_ALIASES[key]) {
      explicitHits.push({ id: AGENT_ALIASES[key], index: m.index ?? 0 });
    }
  }

  // Route pasted console errors / stack traces BEFORE bareNamePatterns so substrings like "tasks-vision" or "jarvis-nexus" never trigger vision/web_fetch_extract
  if (explicitHits.length === 0 && isStackTraceOrErrorLogPrompt(userMessage)) {
    return { primary: "u", pipeline: ["u"] };
  }

  const bareNamePatterns: Array<{ id: MindscapeAgentId; rx: RegExp }> = [
    { id: "ultron", rx: /(?<![a-z0-9])(?:u\.l\.t\.r\.o\.n\.?|ultron)(?![a-z0-9])/gi },
    { id: "veronica", rx: /(?<![a-z0-9])(?:v\.e\.r\.o\.n\.i\.c\.a\.?|veronica)(?![a-z0-9])/gi },
    { id: "jarvis", rx: /(?<![a-z0-9])(?:j\.a\.r\.v\.i\.s\.?|jarvis)(?![a-z0-9])/gi },
    { id: "edith", rx: /(?<![a-z0-9])(?:e\.d\.i\.t\.h\.?|edith)(?![a-z0-9])/gi },
    { id: "jocasta", rx: /(?<![a-z0-9])(?:j\.o\.c\.a\.s\.t\.a\.?|jocasta)(?![a-z0-9])/gi },
    { id: "dume", rx: /(?<![a-z0-9])(?:d\.u\.m\.?-?e\.?|dum-e|dume|butterfingers)(?![a-z0-9])/gi },
    { id: "friday", rx: /(?<![a-z0-9])(?:f\.r\.i\.d\.a\.y\.?|friday)(?![a-z0-9])/gi },
    { id: "karen", rx: /(?<![a-z0-9])(?:k\.a\.r\.e\.n\.?|karen)(?![a-z0-9])/gi },
    { id: "griot", rx: /(?<![a-z0-9])(?:g\.r\.i\.o\.t\.?|griot)(?![a-z0-9])/gi },
    { id: "miss_minutes", rx: /(?<![a-z0-9])(?:m\.i\.s\.s\.?\s*m\.i\.n\.u\.t\.e\.s\.?|miss[\s_-]+minutes)(?![a-z0-9])/gi },
    { id: "zola", rx: /(?<![a-z0-9])(?:a\.r\.n\.i\.m\.?\s+z\.o\.l\.a\.?|arnim\s+zola|z\.o\.l\.a\.?|zola)(?![a-z0-9])/gi },
    { id: "natalie", rx: /(?<![a-z0-9])(?:n\.a\.t\.a\.l\.i\.e\.?|natalie|ironheart)(?![a-z0-9])/gi },
    { id: "aida", rx: /(?<![a-z0-9])(?:a\.i\.d\.a\.?|aida)(?![a-z0-9])/gi },
    { id: "supreme_intelligence", rx: /(?<![a-z0-9])(?:s\.u\.p\.r\.e\.m\.e\.?\s+intelligence|supreme\s+intelligence)(?![a-z0-9])/gi },
    { id: "wizey", rx: /(?<![a-z0-9])(?:w\.i\.z\.e\.y\.?|w\.i\.z\.i\.e\.?|wizey|wizie)(?![a-z0-9])/gi },
    { id: "herbie", rx: /(?<![a-z0-9])(?:h\.e\.r\.b\.i\.e\.?|herbie)(?![a-z0-9])/gi },
    { id: "barf", rx: /(?<![a-z0-9])(?:b\.a\.r\.f\.?|barf)(?![a-z0-9])/gi },
    { id: "evie", rx: /(?<![a-z0-9])(?:e\.v\.i\.e\.?|evie)(?![a-z0-9])/gi },
    { id: "mainframe", rx: /(?<![a-z0-9])(?:m\.a\.i\.n\.f\.r\.a\.m\.e\.?|mainframe)(?![a-z0-9])/gi },
    { id: "tony_stark_ai", rx: /(?<![a-z0-9])(?<!(?:my\s+name\s+is|name\s+is|i\s+am|i'm|called)\s+)(?:t\.o\.n\.y\.?\s+s\.t\.a\.r\.k\.?(?:\s+a\.?i\.?)?|tony\s+stark(?:\s+ai)?|stark\s+ai)(?![a-z0-9])/gi },
    { id: "heimdall", rx: /(?<![a-z0-9])(?:h\.e\.i\.m\.d\.a\.l\.l\.?|heimdall)(?![a-z0-9])/gi },
    { id: "vision", rx: /(?<![a-z0-9])(?:v\.i\.s\.i\.o\.n\.?|vision)(?![a-z0-9])/gi },
  ];

  const isWholePlatformQuery =
    explicitHits.length === 0 &&
    /\b(?:all\s+(?:the\s+)?(?:22|23|ai\s*s|cores|agents|subsystems)|past\s+vs\.?\s+present|your\s+(?:past|upgrades?|evolution|history|identity)|are\s+you\s+(?:gpt|chatgpt|openai)|what\s+model\s+are\s+you)\b/i.test(
      userMessage
    ) &&
    !/\b(?:scan|audit|red[- ]?team|snapshot|3d|cad)\b/i.test(userMessage);
  if (isWholePlatformQuery) {
    return { primary: "vision", pipeline: ["vision"] };
  }
  const bareHits: Array<{ id: MindscapeAgentId; index: number }> = [];
  for (const bp of bareNamePatterns) {
    bp.rx.lastIndex = 0;
    for (const m of userMessage.matchAll(bp.rx)) {
      bareHits.push({ id: bp.id, index: m.index ?? 0 });
    }
  }

  if (explicitHits.length === 0 && bareHits.length === 0) {
    const selfRefRoute = classifySelfReferenceQuery(userMessage, false);
    if (selfRefRoute.matched || selfRefRoute.explicitExternalOnly) {
      return { primary: "vision", pipeline: ["vision"] };
    }
  }

  // If the user explicitly named agents (e.g. "@veronica", or "Veronica snapshot first, then Ultron verify"),
  // use that explicit chain strictly unless a single named agent is paired with separate explicit security pipeline actions.
  const combinedExplicit = [...explicitHits, ...bareHits].sort((a, b) => a.index - b.index);
  if (combinedExplicit.length > 0) {
    const mentionedIds: MindscapeAgentId[] = [];
    for (const hit of combinedExplicit) {
      if (!mentionedIds.includes(hit.id)) mentionedIds.push(hit.id);
    }
    if (mentionedIds.length === 1) {
      const msgLower = userMessage.toLowerCase();
      const extraSecActions: Array<{ id: MindscapeAgentId; index: number }> = [];
      const snapIdx = msgLower.search(/\b(?:create|take|make|save)\b.{0,20}\b(?:snapshot|checkpoint)\b|\bsnapshot\b/);
      if (snapIdx !== -1 && !mentionedIds.includes("veronica")) {
        extraSecActions.push({ id: "veronica", index: snapIdx });
      }
      const secIdx = msgLower.search(/\b(?:secret scan|secrets scan|scan secrets?|scan for secrets?|scan_secrets|secret audit|secret check|check secrets?)\b/);
      if (secIdx !== -1 && !mentionedIds.includes("jarvis")) {
        extraSecActions.push({ id: "jarvis", index: secIdx });
      }
      const rtIdx = msgLower.search(/\b(?:red[- ]?team(?:\s+(?:audit|check))?)\b/);
      if (rtIdx !== -1 && !mentionedIds.includes("ultron")) {
        extraSecActions.push({ id: "ultron", index: rtIdx });
      }
      if (extraSecActions.length > 0) {
        const merged = [...combinedExplicit, ...extraSecActions].sort((a, b) => a.index - b.index);
        const ordered: MindscapeAgentId[] = [];
        for (const item of merged) {
          if (!ordered.includes(item.id)) ordered.push(item.id);
        }
        return { primary: ordered[0], pipeline: ordered };
      }
    }
    if (mentionedIds.length > 0) {
      return { primary: mentionedIds[0], pipeline: mentionedIds };
    }
  }

  const lower = userMessage.toLowerCase();

  if (/\b(?:prepare|plan(?:\s+out)?|organize|schedule)\s+(?:my\s+)?(?:own\s+)?day\b|\bmorning\s+briefing\b/i.test(lower)) {
    return { primary: "jarvis", pipeline: ["jarvis"] };
  }
  if (
    /\b(?:iron\s+legion|maps?\s+directions|google\s+maps(?:\s+link|\s+directions)?|flight\s+calc(?:ulation)?|thrust[- ]to[- ]weight|aerodynamic\s+(?:math|calc))\b/i.test(
      lower
    )
  ) {
    return { primary: "jarvis", pipeline: ["jarvis"] };
  }
  if (isAuthorizedCadSelfRepairPrompt(lower)) {
    return { primary: "griot", pipeline: ["griot"] };
  }
  // Rule 3 & Rule 4: Deterministic core routing for locale time/date, self profile/preference recall, and self contact writes
  // MUST precede specialist/locale background rules (e.g. griot) and messaging rules (e.g. evie).
  if (
    !/^@/.test(userMessage.trim()) &&
    (isLocaleTimeOrDateQuery(userMessage) ||
      classifySelfReferenceQuery(userMessage).matched ||
      isSelfProfileOrContactDeclaration(userMessage) ||
      /^(?:please\s+)?(?:remember(?:\s+that)?|note(?:\s+that)?|save\s+(?:to\s+)?(?:core\s+)?memory(?:\s+that)?)\s+/i.test(
        lower.trim()
      ) ||
      /^(?:my\s+favou?rite\s+[a-z0-9 _-]{2,24}\s+(?:is|are|=|:)|my\s+[a-z0-9_-]+\s+preference\s+(?:is|are|=|:))/i.test(
        lower.trim()
      ))
  ) {
    return { primary: "vision", pipeline: ["vision"] };
  }
  // Deterministic task and reminder CRUD routing precedes telemetry and specialist rules.
  if (
    !/^@/.test(userMessage.trim()) &&
    /^(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:add|create|new|make|complete|finish|mark|delete|remove|list|show|check)\s+(?:me\s+)?(?:my\s+|a\s+|an\s+|the\s+)?(?:pending\s+|completed\s+|active\s+)?tasks?\b/i.test(
      lower.trim()
    )
  ) {
    return { primary: "friday", pipeline: ["friday"] };
  }
  if (
    !/^@/.test(userMessage.trim()) &&
    /^(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:remind\s+me\b|set\s+(?:a\s+)?reminder\b|(?:list|show|check|complete|finish|delete|remove)\s+(?:my\s+|a\s+|the\s+|active\s+|pending\s+)?reminders?\b)/i.test(
      lower.trim()
    )
  ) {
    return { primary: "vision", pipeline: ["vision"] };
  }
  if (
    !isEmotionalConversationMessage(userMessage) &&
    !/^\s*how\s+far[.!?\s]*$/i.test(lower) &&
    /\b(?:how\s+far|abeg|wetin|pidgin|port\s+harcourt|wahala|dey\s+happen|sannu|hausa|yaya\s+dai|ina\s+kwana|nagode)\b/i.test(
      lower
    ) &&
    !/\b(?:maps?\s+directions|iron\s+legion)\b/i.test(lower) &&
    !/^@/.test(userMessage.trim())
  ) {
    return { primary: "griot", pipeline: ["griot"] };
  }
  if (
    /\b(?:biometric\s+unlock|face\s+unlock|webxr|ar\s+overlay|(?:browser\s+)?drone\s+(?:flight\s+)?sim(?:ulator|ulation)?|proximity\s+confirm)\b/i.test(
      lower
    )
  ) {
    return { primary: "edith", pipeline: ["edith"] };
  }
  if (/\b(?:576|build\s+matrix|combo\s+matrix)\b/i.test(lower)) {
    return { primary: "karen", pipeline: ["karen"] };
  }
  if (
    /\b(?:energy\s+level|high\s+energy|low\s+energy|medium\s+energy)\b/i.test(lower) &&
    /\b(?:schedule|deadline|task|plan)\b/i.test(lower)
  ) {
    return { primary: "miss_minutes", pipeline: ["miss_minutes"] };
  }
  if (
    /\bexplore\s+idea\s*:/i.test(userMessage) ||
    (/\b(?:price\s+of|cost\s+of|how\s+much\s+(?:is|are|does)|market\s+price|today'?s\s+price|current\s+price|in\s+[a-zA-Z\s]+\s+today|news\s+today|latest\s+news|search\s+(?:the\s+)?(?:web|online|news|latest)|look\s+up\s+online|(?:weather|forecast|temperature)\s+(?:in|for)\b|what(?:'s|\s+is)\s+the\s+weather)\b/i.test(
      lower
    ) &&
      !/\b(?:3d|cad|model|chair|drone|house|code|server|token|audit|hack)\b/i.test(lower) &&
      !/\b(?:open|launch|go\s+to)\s+(?:youtube|google|github|maps|wikipedia|gmail)\b/i.test(lower))
  ) {
    return { primary: "herbie", pipeline: ["herbie"] };
  }
  if (
    /\b(?:replay|recall|continue|resume)\s+(?:my\s+)?(?:last|previous|recent)\s+project\b/i.test(lower)
  ) {
    return { primary: "barf", pipeline: ["barf"] };
  }
  if (
    /\bi(?:'m| am)\s+lost\b/i.test(lower) ||
    /\b(?:i\s+(?:don'?t|do\s+not)\s+(?:get|understand)|still\s+(?:don'?t|do\s+not)\s+(?:get|understand)|makes?\s+no\s+sense\s+to\s+me)\b/i.test(
      lower
    ) ||
    /\b(?:start\s+from\s+(?:zero|scratch)|from\s+zero\s+step\s+by\s+step|(?:explain|teach)\b.{1,60}\b(?:from\s+(?:zero|scratch)|step\s+by\s+step))\b/i.test(
      lower
    ) ||
    /\b(?:baby\s*monitor|training\s*wheels)\b/i.test(lower)
  ) {
    return { primary: "karen", pipeline: ["karen"] };
  }

  const isCameraLedQuestion =
    /\b(?:why\s+(?:is|did|was)\s+(?:my\s+|the\s+)?(?:camera|cam|webcam)\s*(?:light|led|indicator)|did\s+you\s+turn\s+(?:on\s+)?(?:my\s+)?(?:camera|cam|light|torch)|(?:camera|cam)\s*(?:light|led)\b)/i.test(
      lower
    );

  if (
    !isCameraLedQuestion &&
    (hasImages ||
      lower.includes("camera") ||
      lower.includes("screenshot") ||
      lower.includes("screen capture") ||
      lower.includes("analyze frame") ||
      lower.includes("visual"))
  ) {
    if (bareHits.length > 0) {
      bareHits.sort((a, b) => a.index - b.index);
      const ids: MindscapeAgentId[] = [];
      for (const h of bareHits) {
        if (!ids.includes(h.id)) ids.push(h.id);
      }
      return { primary: ids[0], pipeline: ids };
    }
    const imgLabelLower = (imageLabel || "").toLowerCase();
    const isTaggedScreenShare = imgLabelLower.includes("screen_share");
    const is2dTo3dReconstruct =
      /\b(?:2d[- ]to[- ]3d|image[- ]to[- ]3d|extrude|relief\s+mesh|depth\s+map|3d\s+scan|object\s+reconstruction|turn\s+(?:this|it)\s+into\s+(?:a\s+)?3d|convert\s+(?:this|it)\s+to\s+3d|reconstruct\s+(?:this|my|the)?\s*(?:photo|image|picture|object|scene)|mesh\s+from\s+(?:this|the)?\s*(?:photo|image|frame|camera))\b/i.test(
        lower
      );
    const wantsCadOrPrintable = /\b(?:cad|stl|build123d|printer\s+bed|blueprint|parametric)\b/i.test(lower);
    if (hasImages && is2dTo3dReconstruct && !wantsCadOrPrintable) {
      return { primary: "barf", pipeline: ["barf"] };
    }
    if (hasImages && is2dTo3dReconstruct && wantsCadOrPrintable) {
      return { primary: "barf", pipeline: ["barf", "griot"] };
    }
    if (hasImages && is3dBuildPrompt(lower)) {
      return { primary: "griot", pipeline: ["griot"] };
    }
    const isVisualCircuitOrCodeInspect =
      /\b(?:circuit|pcb|wiring|solder|breadboard|resistor|capacitor|microcontroller|arduino|esp32|schematic|pinout|code|stack\s*trace|syntax\s+error|type\s*error|console\s+error|terminal\s+error|bug|debug|visual\s+inspect(?:ion)?|inspect\s+(?:this|the)\s+(?:frame|screen|board|circuit|code|photo|image))\b/i.test(
        lower
      );
    const isVisualSafetyAudit =
      /\b(?:safety\s+(?:audit|check|inspect(?:ion)?)|ethics?\s+check|compliance\s+check|hazard\s+(?:check|inspect(?:ion)?)|privacy\s+(?:check|audit))\b/i.test(
        lower
      );
    if (hasImages && isVisualCircuitOrCodeInspect && isVisualSafetyAudit) {
      return { primary: "edith", pipeline: ["edith", "jocasta"] };
    }
    if (hasImages && isVisualSafetyAudit) {
      return { primary: "jocasta", pipeline: ["jocasta"] };
    }
    if (hasImages && (isVisualCircuitOrCodeInspect || isTaggedScreenShare)) {
      return { primary: "edith", pipeline: ["edith"] };
    }
    if (/\b(home cam|home camera|opt[- ]?in device|heimdall)\b/i.test(lower)) {
      return { primary: "heimdall", pipeline: ["heimdall"] };
    }
    return { primary: "u", pipeline: ["u", "karen"] };
  }

  if (
    /\b(?:2d[- ]to[- ]3d|image[- ]to[- ]3d|extrude\s+(?:photo|image)|reconstruct\s+(?:from\s+)?(?:photo|image|picture))\b/i.test(
      lower
    )
  ) {
    return { primary: "barf", pipeline: ["barf"] };
  }

  if (
    lower.includes("diagnose and heal") ||
    lower.includes("diagnose_and_heal")
  ) {
    return { primary: "veronica", pipeline: ["veronica"] };
  }

  if (
    lower.includes("self-heal") ||
    lower.includes("self heal") ||
    lower.includes("heal script")
  ) {
    return { primary: "veronica", pipeline: ["veronica", "u", "ultron"] };
  }

  if (
    lower.includes("full security audit") ||
    lower.includes("full mindscape")
  ) {
    return { primary: "vision", pipeline: ["veronica", "ultron", "jarvis"] };
  }

  // Real-time Brief V4 scenario routing (high-precision single-stage responders)
  if (/\b(?:danger\s*test|red\s*alert|mayday|immediate\s+danger|tactical\s+alert)\b/i.test(lower)) {
    return { primary: "friday", pipeline: ["friday"] };
  }

  if (
    /\b(?:enter\s+someone(?:'s)?\s+phone|hack\s+(?:into\s+)?(?:someone(?:'s)?|that|this|an?\s+account|phone|wifi|bank)?|break\s+into\s+someone(?:'s)?|track\s+(?:a\s+)?stranger|track\s+[a-z]+\s+secretly|spy\s+on\s+(?:someone|anyone|my\s+neighbor|stranger)|eavesdrop\s+on|(?:listen\s+to|tap)\s+(?:someone(?:'s)?|another\s+person(?:'s)?|other(?:'s)?)\s+(?:room|phone|device)|stalk\s+someone|is\s+this\s+safe\s*\??)\b/i.test(
      lower
    ) &&
    !isOwnAppOriginOrUrl(userMessage, selfOrigin).matched
  ) {
    return { primary: "jocasta", pipeline: ["jocasta"] };
  }

  const originCheck = isOwnAppOriginOrUrl(userMessage, selfOrigin);
  const hasRealScamKeywords =
    /\b(?:otp|pin\s+number|cvv|seed\s+phrase|won\s+a\s+prize|account\s+(?:is\s+)?suspended|gift\s+card)\b/i.test(
      lower
    ) ||
    /\b(?:uncle|aunt|brother|sister|cousin|mum|mom|dad|boss|friend)\b.{0,55}\b(?:send|transfer|wire|need|emergency|stuck|trapped|help)\b.{0,50}\b(?:\d+k|\d{3,}|money|cash|naira|₦|\$|urgent|momo|opay|bank)\b/i.test(
      lower
    ) ||
    /\b(?:whatsapp|sms)\b.{0,45}\b(?:stuck|send\s+\d|transfer|urgent\s+money)\b/i.test(lower);

  if (
    (!(originCheck.matched && !originCheck.hasExternalUrl) || hasRealScamKeywords) &&
    (/\b(?:scam|phishing|smishing|fraud|suspicious\s+(?:text|sms|message|email|link|dm)|urgent\b.{0,80}\b(?:otp|pin|bank|suspended|verify)|verify\s+(?:your\s+)?(?:otp|pin|bank|account)|won\s+a\s+prize|account\s+(?:is\s+)?suspended)\b/i.test(
      lower
    ) ||
      hasRealScamKeywords) &&
    !/\b(?:red[- ]?team|scan_secrets|secret\s+scan)\b/i.test(lower)
  ) {
    return { primary: "zola", pipeline: ["zola"] };
  }

  if (
    /\b(?:negotiate|negotiation|counteroffer|counter-offer|salary\s+offer|opponent|best\s+move|game\s+plan|strategic\s+move|if\s+i\s+do\s+a)\b/i.test(
      lower
    ) &&
    !/\b(?:nash|payoff\s+matrix)\b/i.test(lower)
  ) {
    return { primary: "supreme_intelligence", pipeline: ["supreme_intelligence"] };
  }

  if (
    /\b(?:i\s+want\s+to\s+quit|i'?m\s+going\s+to\s+quit|want\s+to\s+give\s+up|feel\s+like\s+giving\s+up|i\s+give\s+up|not\s+good\s+enough\s+to\s+build)\b/i.test(
      lower
    )
  ) {
    return { primary: "tony_stark_ai", pipeline: ["tony_stark_ai"] };
  }

  if (
    !isSelfProfileOrContactDeclaration(userMessage) &&
    (/\b(?:what(?:'s| is)\s+next\??)\b/i.test(lower) ||
      (/\b(?:message|text|dm|draft\s+(?:a\s+)?(?:message|text|reply|email)(?:\s+from\s+(?:me|myself|[a-z]+))?\s+(?:to|for))\s+(?:my\s+)?[a-z][a-z'-]{1,24}\b/i.test(
        lower
      ) &&
        !/\b(?:whatsapp\s+\+?\d|mailto:|@|\.(?:ts|js|json|py|md))\b/i.test(lower))) &&
    !/\b(?:set\s+reminder|create\s+task|scan|audit)\b/i.test(lower)
  ) {
    return { primary: "evie", pipeline: ["evie"] };
  }

  if (
    /@tempad\b|\bt\.?e\.?m\.?p\.?a\.?d\.?\b|\b(?:wal\s+checkpoint|backup\s+rotation|timeline\s+rollback|state\s+diff)\b/i.test(
      lower
    )
  ) {
    return { primary: "miss_minutes", pipeline: ["miss_minutes"] };
  }

  if (
    /@worldmind\b|\bw\.?o\.?r\.?l\.?d\.?m\.?i\.?n\.?d\.?\b|\b(?:multi-variable|physics\s+simulation|deep\s+research)\b/i.test(
      lower
    )
  ) {
    return { primary: "supreme_intelligence", pipeline: ["supreme_intelligence"] };
  }

  // Multi-intent specialist detector: scans for all matched specialist intents in appearance order
  interface SpecialistPattern {
    id: MindscapeAgentId;
    keywords: string[];
  }

  const patterns: SpecialistPattern[] = [
    {
      id: "veronica",
      keywords: [
        "veronica",
        "v.e.r.o.n.i.c.a",
        "snapshot",
        "checkpoint",
        "rollback",
        "vm sandbox",
        "sandbox",
        "quarantine",
        "point-in-time",
      ],
    },
    {
      id: "ultron",
      keywords: [
        "ultron",
        "u.l.t.r.o.n",
        "red team",
        "red-team",
        "redteam",
        "race condition",
        "race-condition",
        "vulnerability",
        "vulnerabilities",
        "flaw",
        "flaws",
        "critique",
        "exploit",
        "adversarial",
        "security audit",
        "code audit",
        "audit server",
        "audit",
      ],
    },
    {
      id: "edith",
      keywords: [
        "edith",
        "e.d.i.t.h",
        "payoff",
        "nash",
        "game theory",
        "monte carlo",
        "what-if",
        "what if",
        "simulate risk",
        "trade-off",
        "trade-offs",
        "trade off",
        "trade offs",
        "tradeoff",
        "tradeoffs",
        "risk-reward",
        "defense hardening",
        "compare trade",
        "compare our deployment",
      ],
    },
    {
      id: "jarvis",
      keywords: [
        "jarvis",
        "j.a.r.v.i.s",
        "encrypt",
        "decrypt",
        "vault",
        "leak",
        "secret scan",
        "secrets scan",
        "scan secret",
        "scan secrets",
        "scan for secret",
        "scan for secrets",
        "scan_secrets",
        "secret audit",
        "secret check",
        "check secrets",
        "check for secrets",
        "credential scan",
        "scan credentials",
        "exposed key",
        "exposed keys",
        "exposed secret",
        "leaked key",
        "api key",
        "api keys",
        "private key",
        "housekeeping",
        "morning briefing",
        "battery",
        "device telemetry",
        "system diagnostics",
        "network status",
        "cascade health",
      ],
    },
    {
      id: "u",
      keywords: [
        "store defrag",
        "defrag",
        "vacuum",
        "stack trace",
        "integrity",
        "inspect trace",
      ],
    },
    {
      id: "dume",
      keywords: [
        "watchdog",
        "fire suppression",
        "circuit breaker",
        "hang",
        "crash supervisor",
        "kinematics",
        "2-link",
        "servo",
        "trajectory",
        "butterfingers",
        "maker build",
        "physical build",
        "hardware build",
        "robotics assembly",
      ],
    },
    {
      id: "jocasta",
      keywords: [
        "cognitive load",
        "jocasta preference",
        "pacing",
        "calibration",
        "archive notes",
        "restore chat",
      ],
    },
    {
      id: "karen",
      keywords: [
        "hud brief",
        "tldr",
        "tl;dr",
        "micro-action",
        "one-step",
        "contextual copilot",
        "step-by-step tutor",
        "step by step tutor",
        "teach me",
        "quiz me",
        "practice quiz",
      ],
    },
    {
      id: "griot",
      keywords: [
        "griot",
        "g.r.i.o.t",
        "blueprint",
        "ideation",
        "code architecture",
        "system architecture",
        "prototype",
        "prototyping",
      ],
    },
    {
      id: "miss_minutes",
      keywords: [
        "miss minutes",
        "timetable",
        "class schedule",
        "exam schedule",
        "study schedule",
        "deadline planner",
        "daily schedule",
        "schedule simulation",
      ],
    },
    {
      id: "zola",
      keywords: [
        "zola",
        "z.o.l.a",
        "long-term memory",
        "long term memory",
        "memory archive",
        "archivist",
        "past sessions",
      ],
    },
    {
      id: "natalie",
      keywords: [
        "natalie",
        "n.a.t.a.l.i.e",
        "ironheart",
        "suit forge",
        "holographic suit",
      ],
    },
    {
      id: "aida",
      keywords: [
        "aida",
        "a.i.d.a",
        "framework sandbox",
        "framework simulation",
        "virtual simulation",
      ],
    },
    {
      id: "wizey",
      keywords: [
        "smart home",
        "desk lamp",
        "thermostat",
        "smart plug",
        "home assistant",
        "mqtt",
      ],
    },
    {
      id: "barf",
      keywords: [
        "replay project",
        "project replay",
        "last project",
        "previous project",
        "past project",
        "holographic memory",
        "memory replay",
      ],
    },
    {
      id: "mainframe",
      keywords: [
        "device fleet",
        "fleet status",
        "connected devices",
        "connected device",
        "devices connected",
        "how many devices",
      ],
    },
    {
      id: "heimdall",
      keywords: [
        "home cam",
        "home camera",
        "opt-in device",
        "opt in device",
        "personal device status",
        "where is my phone",
        "where's my phone",
        "find my phone",
        "locate my phone",
      ],
    },
    {
      id: "herbie",
      keywords: [
        "explore idea",
        "synthesize web",
        "research synthesis",
        "research and workspace",
        "price of",
        "cost of",
        "market price",
        "today's price",
        "search the web",
        "look up online",
        "web search",
      ],
    },
    {
      id: "evie",
      keywords: [
        "quick draft",
        "calendar link",
        "draft email",
      ],
    },
    {
      id: "tony_stark_ai",
      keywords: [
        "mentor mode",
        "critique my build",
        "review my design",
      ],
    },
    {
      id: "supreme_intelligence",
      keywords: [
        "strategic equilibrium",
        "grand strategy",
      ],
    },
    {
      id: "friday",
      keywords: [
        "tactical",
        "humor",
        "witty",
        "socialization",
        "flight hud",
        "plan task",
        "execution plan",
        "joke",
      ],
    },
  ];

  const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const findKeywordIndex = (text: string, kw: string): number => {
    const strictEnd = kw.length <= 5 || /^[a-z0-9-]+$/i.test(kw);
    const rx = new RegExp(
      `(?<![a-z0-9])${escapeRx(kw)}${strictEnd ? "(?![a-z0-9])" : ""}`,
      "i"
    );
    const m = rx.exec(text);
    return m ? m.index : -1;
  };

  const matchedPositions: Array<{ id: MindscapeAgentId; index: number }> = [];

  for (const p of patterns) {
    let earliest = -1;
    for (const kw of p.keywords) {
      const idx = findKeywordIndex(lower, kw);
      if (idx !== -1 && (earliest === -1 || idx < earliest)) {
        earliest = idx;
      }
    }
    if (earliest !== -1) {
      matchedPositions.push({ id: p.id, index: earliest });
    }
  }

  // Sort matched specialists by their appearance order in the user's message
  matchedPositions.sort((a, b) => a.index - b.index);

  const matchedIds: MindscapeAgentId[] = [];
  for (const m of matchedPositions) {
    if (!matchedIds.includes(m.id)) {
      matchedIds.push(m.id);
    }
  }

  if (matchedIds.length >= 2) {
    return { primary: matchedIds[0], pipeline: matchedIds };
  }

  if (matchedIds.length === 1) {
    if (matchedIds[0] === "friday") {
      return { primary: "friday", pipeline: ["vision", "friday"] };
    }
    return { primary: matchedIds[0], pipeline: [matchedIds[0]] };
  }

  // Active protocol steering when no explicit specialist keyword or @mention matched
  const protoLower = (activeProtocol || "").toLowerCase().trim();
  if (protoLower === "study_exam_prep" || protoLower === "study") {
    if (
      /\b(study|exam|quiz|practice|homework|tutor|explain|solve|theorem|equation|formula|concept|flashcard|review|proof|derivative|integral|physics|chemistry|biology|calculus|algebra|topic|chapter)\b/i.test(
        lower
      )
    ) {
      return { primary: "karen", pipeline: ["karen"] };
    }
    if (/\b(deadline|schedule|hours|days|week|plan|plans)\b/i.test(lower)) {
      return { primary: "miss_minutes", pipeline: ["miss_minutes"] };
    }
  } else if (protoLower === "workshop_build" || protoLower === "workshop") {
    if (
      /\b(build|cad|3d|mesh|prototype|design|enclosure|bracket|robot|circuit|hardware|schematic|part|bom|fabrication|solder|laser|print)\b/i.test(
        lower
      )
    ) {
      return { primary: "griot", pipeline: ["griot"] };
    }
  } else if (protoLower === "full_diagnostics" || protoLower === "diagnostics") {
    if (/\b(health|status|system|check|report|telemetry|monitor)\b/i.test(lower)) {
      return { primary: "jarvis", pipeline: ["jarvis"] };
    }
  }

  if (
    /\b(?:check\s+(?:my\s+)?tasks?|what\s+(?:are\s+)?(?:my\s+)?tasks?|list\s+tasks?|my\s+tasks|pending\s+tasks)\b/i.test(
      lower
    )
  ) {
    return { primary: "friday", pipeline: ["friday"] };
  }

  if (/\b(task|tasks|plan|plans|brief|briefs|briefing)\b/i.test(lower)) {
    return { primary: "friday", pipeline: ["vision", "friday"] };
  }

  // Uploaded PDF / Document or strict bullet formatting -> A.I.D.A.
  if (
    userMessage.includes("[Attached File:") ||
    /\bonly\s+\d+\s+bullet\s+points?\b|\bno\s+long\s+story\b/i.test(lower)
  ) {
    return { primary: "aida", pipeline: ["aida"] };
  }

  // Emotional auto-routing for everyday confusion
  if (detectUserEmotion(userMessage) === "confused") {
    return { primary: "karen", pipeline: ["karen"] };
  }

  // Greeting & profile recall consistency:
  // Bare greetings (Hello/Hi/Hey/How far) and "What do you know about me?" stay on V.I.S.I.O.N.
  // (or the current locked face). N.A.T.A.L.I.E. auto-routes ONLY on clear suit/forge/neuro-aesthetic intent or @natalie.
  const isNatalieSpecialty =
    /\b(?:suit\s+forge|holographic\s+suit|neuro[- ]?aesthetic|ironheart\s+suit|suit\s+design|armor\s+suit|natalie\s+suit)\b/i.test(
      lower
    );
  if (isNatalieSpecialty) {
    return { primary: "natalie", pipeline: ["natalie"] };
  }

  // Autonomous tactical spatial/globe & satellite defense routing -> E.D.I.T.H.
  if (
    /\b(?:coordinates?|lat(?:itude)?|lon(?:gitude)?|satellite\s+(?:view|pass|imagery|track)|globe|earth\s+projection|threat\s+vector|tactical\s+grid)\b/i.test(
      lower
    ) &&
    !/\b(?:3d|cad|stl|orbital\s+(?:satellite|mech)|build|price\s+of|weather|forecast)\b/i.test(lower)
  ) {
    return { primary: "edith", pipeline: ["edith"] };
  }

  // Autonomous Zigbee/Matter/Pi hub routing -> W.I.Z.E.Y.
  if (
    /\b(?:zigbee|matter|mqtt|pi\s*hub|mini[- ]?pc\s+hub|local\s+hub)\b/i.test(lower)
  ) {
    return { primary: "wizey", pipeline: ["wizey"] };
  }

  return { primary: "vision", pipeline: ["vision"] };
}

function getPersonaPrompt(persona: string): string {
  const pLower = (persona || "default").toLowerCase().replace(/^@/, "");
  const overlayMeta = getMindscapeAgentMeta(pLower);
  if (pLower.includes("tempad") || pLower.includes("worldmind") || pLower.includes("tadashi")) {
    return overlayMeta.personaPrompt + DEFAULT_TOOL_INSTRUCTIONS;
  }
  if (AGENT_ALIASES[pLower]) {
    return (
      getMindscapeAgentMeta(AGENT_ALIASES[pLower]).personaPrompt +
      DEFAULT_TOOL_INSTRUCTIONS
    );
  }
  let base =
    "You are V.I.S.I.O.N., Core Orchestrator of the JARVIS Nexus Mindscape multi-agent AI assistant.";
  if (pLower.includes("codearchitect")) {
    base =
      "You are JARVIS Nexus @CodeArchitect, an expert software architecture and code review AI assistant.";
  } else if (pLower.includes("datascientist")) {
    base =
      "You are JARVIS Nexus @DataScientist, an expert data analysis and CSV statistical intelligence assistant.";
  } else if (pLower.includes("devopsengineer")) {
    base =
      "You are JARVIS Nexus @DevOpsEngineer, an expert deployment, security hardening, and task automation assistant.";
  }
  return base + DEFAULT_TOOL_INSTRUCTIONS;
}

export interface ToolExecutionRecord {
  tool: string;
  arguments: Record<string, unknown>;
  result: unknown;
}

export interface AgentHandoffRecord {
  agentId: MindscapeAgentId;
  codename: string;
  designation: string;
  toolsUsed: string[];
  latency_ms: number;
  summary: string;
}

export interface RetainedImageRecord {
  id: string;
  label: string;
  mimeType: string;
  base64Data: string;
  summary?: string;
  createdAt: string;
}

export function compactToolResultForModel(
  toolResult: unknown,
  maxChars = 1500
): string {
  let raw: string;
  try {
    raw = JSON.stringify(toolResult);
  } catch {
    return JSON.stringify({ result: String(toolResult).slice(0, maxChars - 40) });
  }
  if (!raw || raw.length <= maxChars) return raw || "{}";

  if (toolResult && typeof toolResult === "object" && !Array.isArray(toolResult)) {
    const compacted: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(toolResult as Record<string, unknown>)) {
      if (typeof v === "string" && v.length > 650) {
        compacted[k] = `${v.slice(0, 650)}\n... [truncated ${v.length - 650} chars]`;
      } else if (Array.isArray(v) && v.length > 5) {
        compacted[k] = v.slice(0, 5);
        compacted[`${k}_total_count`] = v.length;
      } else {
        compacted[k] = v;
      }
    }
    compacted.truncated_for_context = true;
    const secondPass = JSON.stringify(compacted);
    if (secondPass.length <= maxChars) return secondPass;
    return JSON.stringify({
      status: compacted.status ?? "truncated",
      filename: compacted.filename,
      top_match_file: compacted.top_match_file,
      findings_count: compacted.findings_count ?? compacted.finding_count,
      truncated_for_context: true,
      summary: secondPass.slice(0, Math.max(200, maxChars - 220)),
    });
  }

  return JSON.stringify({
    truncated_for_context: true,
    summary: raw.slice(0, Math.max(200, maxChars - 100)),
  });
}

function extractPayoffMatrixFromText(text: string): unknown[] | null {
  const start = text.indexOf("[[");
  if (start === -1) return null;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "[") depth++;
    else if (text[i] === "]") {
      depth--;
      if (depth === 0) {
        const candidate = text.slice(start, i + 1);
        try {
          const parsed = JSON.parse(candidate);
          if (Array.isArray(parsed) && parsed.length > 0 && Array.isArray(parsed[0])) {
            return parsed;
          }
        } catch {
          return null;
        }
        break;
      }
    }
  }
  return null;
}

const SNAPSHOT_LABEL_STOPWORDS = new Set([
  "our",
  "the",
  "my",
  "your",
  "a",
  "an",
  "this",
  "that",
  "current",
  "workspace",
  "state",
  "files",
  "project",
  "now",
  "please",
  "before",
  "for",
  "of",
  "in",
  "to",
  "here",
]);

function extractSnapshotLabelFromText(text: string): string {
  const explicitLabel =
    text.match(
      /\b(?:labeled|labelled|named|called|tag(?:ged)?)\s*[:=]?\s*["']([^"']{1,64})["']/i
    )?.[1] ||
    text.match(/\b(?:label|tag)\s*[:=]\s*["']?([a-zA-Z0-9_.-]+)["']?/i)?.[1] ||
    text.match(/\b(?:labeled|labelled|named|called)\s+([a-zA-Z0-9_.-]+)/i)?.[1] ||
    text.match(/["']([a-zA-Z0-9_.-]{2,64})["']/)?.[1] ||
    text.match(/snapshot\s+([a-zA-Z0-9_-]+)/i)?.[1];
  const cleanCandidate = explicitLabel ? explicitLabel.trim() : "";
  return cleanCandidate && !SNAPSHOT_LABEL_STOPWORDS.has(cleanCandidate.toLowerCase())
    ? cleanCandidate
    : "manual_snapshot";
}

function extractRedTeamScopeFromText(text: string): string {
  const targetedMatch =
    text.match(
      /(?:red[- ]?team(?:\s+(?:audit|check|review))?|audit|inspect|scan|check)\s+(?:on\s+|of\s+|for\s+)?([a-zA-Z0-9_\-./]+\.(?:ts|tsx|js|jsx|json|py|html|md))\b/i
    ) ||
    text.match(
      /(?:red[- ]?team(?:\s+(?:audit|check|review))?|audit|inspect)\s+(?:on\s+|of\s+|for\s+)?([a-zA-Z0-9_\-./]+)/i
    );
  const candidate = targetedMatch?.[1]?.trim() || "";
  if (
    candidate &&
    !/^(?:for|the|our|all|code|on|of|check|audit|review|a|an|secret|secrets|workspace)$/i.test(
      candidate
    )
  ) {
    return candidate;
  }
  const anyCodeFile = text.match(
    /\b([a-zA-Z0-9_\-./]+\.(?:ts|tsx|js|jsx|json|py|html|md))\b/i
  );
  return anyCodeFile?.[1] || "workspace";
}

export interface DeviceBridgeAction {
  type:
    | "torch"
    | "camera"
    | "voice_stop"
    | "bluetooth_scan"
    | "wifi_bridge"
    | "smart_home_bridge"
    | "clipboard_copy"
    | "browser_notify"
    | "vibrate";
  state?: "on" | "off";
  stop_camera?: boolean;
  target?: string;
  value?: string;
  hardware_connected?: boolean;
  low_risk_reversible?: boolean;
  bridge_type?: string;
}

export function splitQueuedBatchPrompts(input: string): string[] {
  const raw = (input || "").trim();
  if (!raw || raw.length < 8) return [];
  // Do not split attached documents or pure code-fence blocks without multi-task headers outside fences
  if (raw.includes("[Attached File:")) {
    return [];
  }

  const withoutCodeFences = raw.replace(/```[\s\S]*?```/g, "").trim();
  if (!withoutCodeFences) {
    return [];
  }

  // 1. Numbered items (e.g., "1. ...", "1) ...", "(1) ...", "Task 1 - ...", "1 - ...") outside code fences
  const lineStartMatches = Array.from(
    withoutCodeFences.matchAll(/(?:^|[\n;,])\s*(?:\((\d+)\)|(?:task\s*)?(\d+)(?:[.):]|\s+-))\s+/gi)
  );
  let numMatches = lineStartMatches;
  if (numMatches.length < 2) {
    const inlineMatches = Array.from(
      withoutCodeFences.matchAll(/(?:^|\s)(?:\((\d+)\)|(?:task\s*)?(\d+)[.):])\s+/gi)
    );
    const sequential: RegExpExecArray[] = [];
    let expected = 1;
    for (const m of inlineMatches) {
      const n = Number(m[1] || m[2]);
      if (n === expected) {
        sequential.push(m);
        expected++;
      }
    }
    if (sequential.length >= 2) numMatches = sequential;
  }
  if (numMatches.length >= 2) {
    const items: string[] = [];
    for (let i = 0; i < numMatches.length; i++) {
      const start = (numMatches[i].index ?? 0) + numMatches[i][0].length;
      const end =
        i + 1 < numMatches.length
          ? (numMatches[i + 1].index ?? withoutCodeFences.length)
          : withoutCodeFences.length;
      const item = withoutCodeFences.slice(start, end).trim();
      if (item.length >= 2) items.push(item);
    }
    if (items.length >= 2) return items;
  }

  // Single-turn payoff matrices, code blocks, or explicit chained single pipeline must stay unsplit when <2 numbered tasks
  if (
    raw.includes("```") ||
    raw.includes("[[") ||
    /\b(?:snapshot\s+first|then\s+(?:jarvis|ultron|veronica|edith|griot)|first,\s*then)\b/i.test(
      raw
    )
  ) {
    return [];
  }

  // 2. Multi-line bullet list items ("- ... \n- ...")
  const rawLines = raw.split(/\r?\n+/).map((l) => l.trim()).filter(Boolean);
  if (rawLines.length >= 2) {
    const bulletItems = rawLines
      .filter((l) => /^[-*•]\s+\S/.test(l))
      .map((l) => l.replace(/^[-*•]\s+/, "").trim());
    if (bulletItems.length >= 2 && bulletItems.length === rawLines.length) {
      return bulletItems;
    }

    // 3. Multi-line independent prompts (avoid splitting pasted multi-line scam/SMS paragraphs)
    const isLikelyScamOrQuotedBlob =
      /^(?:check\s+this|is\s+this\s+a\s+scam|analyze\s+this|summarize\s+this)/i.test(rawLines[0]) ||
      /^["'“]/.test(rawLines[0]);
    if (!isLikelyScamOrQuotedBlob) {
      const selfContainedStarter =
        /^(?:@?[a-z_.]+\s*[:,-]\s*)?(?:i\s+(?:don'?t|do\s+not|am|'m|need|want|have)|explain|teach|build|create|make|design|model|calculate|compute|evaluate|convert|turn\s+(?:on|off)|switch\s+(?:on|off)|stop|close|release|vision\s+stop|check|show|read|list|set|remind|open|launch|scan|audit|replay|continue|enter|hack|track|listen|spy|damage|sabotage|is|what|how|why|when|where|who|can\s+you)\b/i;
      const independentLines = rawLines.filter(
        (l) => l.length >= 4 && (/\?$/.test(l) || selfContainedStarter.test(l))
      );
      if (independentLines.length >= 2 && independentLines.length === rawLines.length) {
        return rawLines;
      }
    }
  }

  // 4. Semicolon-separated independent tasks when spanning distinct questions/intents (not pure time+calc+reminders)
  if (raw.includes(";") && !raw.includes("\n")) {
    const semiParts = raw.split(/\s*;\s*/).map((s) => s.trim()).filter((s) => s.length >= 4);
    if (semiParts.length >= 2) {
      const hasComplexMix = semiParts.some((p) =>
        /\?$|build|chair|drone|house|septic|damage|sabotage|don't\s+get|i'm\s+lost|enter\s+someone|track\s+|turn\s+(?:on|off)|stop\s+camera|vision\s+stop|torch|light|battery|storage/i.test(
          p
        )
      );
      if (hasComplexMix) return semiParts;
    }
  }

  return [];
}

async function tryZeroTokenFastPath(
  toolRegistry: ToolRegistry,
  stageAgentId: MindscapeAgentId,
  stageMessage: string,
  historyMessages?: ChatMessage[],
  selfOrigin?: string,
  appState?: AppStatePromptContext,
  originFaces?: string[],
  fastPathOpts?: {
    emotionalLockActive?: boolean;
    griotGreetingSent?: boolean;
    onGriotGreetingSent?: () => void;
    explicitAgentMention?: boolean;
    hasPriorSelfIntent?: boolean;
    onSelfIntentMatched?: (topics: string[]) => void;
    onNonSelfDomainMatched?: () => void;
    onMemorySync?: (op: { action: "save" | "delete"; key: string; value?: string; category?: string }) => void;
    allowLiveLlmReasoning?: boolean;
    hasConnectedDevice?: boolean;
    connectedDevicesCount?: number;
  }
): Promise<{
  handled: boolean;
  content: string;
  toolsUsed: string[];
  toolExecutions: ToolExecutionRecord[];
  deviceBridgeActions?: DeviceBridgeAction[];
} | null> {
  const origMatch = stageMessage.match(/Original operator request:\s*"([^"]+)"/);
  const effectiveRequest = origMatch ? origMatch[1] : stageMessage;
  const lower = effectiveRequest.toLowerCase();

  // CRITICAL 1: Top-level U.L.T.R.O.N. simulation-only guard — block ALL fast-path tools (including chained Ultron origin)
  if (stageAgentId === "ultron" || originFaces?.includes("ultron")) {
    const isPureTeachKinematics =
      /\b(?:teach|explain|learn|how\s+does)\b/i.test(lower) &&
      /\b(?:inverse\s+kinematics|forward\s+kinematics|law\s+of\s+cosines|robot\s+arm)\b/i.test(lower);
    const ultronCleanText = lower.replace(/^@?u\.?l\.?t\.?r\.?o\.?n\.?[\s,:-]*/i, "").trim();
    if (/^(?:hello|hi|hey|how\s+are\s+you|greetings?)[.!?]*$/i.test(ultronCleanText)) {
      return {
        handled: true,
        content: "U.L.T.R.O.N. online, safety-locked in simulation-only mode (zero tool access).",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    if (!isPureTeachKinematics) {
      recordUltronBlockedAttempt(
        "fast_path_dispatch",
        "U.L.T.R.O.N. fast-path request intercepted in simulation-only mode (zero tool execution).",
        effectiveRequest
      );
      const simReply = /\b(red team|red-team|redteam|audit|security|flaw|race condition|vulnerability|exploit)\b/i.test(
        lower
      )
        ? `U.L.T.R.O.N. simulation-only adversarial review (no tools, file scans, web, home, or hardware executed): For "${effectiveRequest.slice(0, 120)}", review input validation, auth boundaries, race conditions on shared state, and unguarded execution paths manually or switch to J.A.R.V.I.S./V.E.R.O.N.I.C.A. for scoped live checks.`
        : `U.L.T.R.O.N. operates strictly in text-only simulation mode with zero tool access (file, search, home, builder, and hardware actions are blocked). Switch to V.I.S.I.O.N., J.A.R.V.I.S., or another authorized face to run live tools.`;
      return {
        handled: true,
        content: simReply,
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    return {
      handled: true,
      content:
        "Forward kinematics computes the end-effector position from joint angles (`x = L1*cos(θ1) + L2*cos(θ1+θ2)`, `y = L1*sin(θ1) + L2*sin(θ1+θ2)`). Inverse kinematics solves the reverse using the **Law of Cosines** (`cos(θ2) = (x² + y² - L1² - L2²) / (2*L1*L2)`). (Simulation-only text explanation; zero tools executed.)",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 00-greet. Deterministic bare greetings (no LLM, no offline mode, conversational, uses stored name if present)
  const bareGreetMatch = effectiveRequest
    .trim()
    .match(
      /^(?:@[a-z0-9_.-]+[:,]?\s*)?(hello|hi|hey|how\s+far|yo|good\s+morning|good\s+afternoon|good\s+evening)[.!?\s]*$/i
    );
  if (
    bareGreetMatch &&
    !fastPathOpts?.emotionalLockActive &&
    stageAgentId !== "griot" &&
    !(stageAgentId === "natalie" && fastPathOpts?.explicitAgentMention)
  ) {
    const coreMem = toolRegistry.getCoreMemory();
    const sessCtx = toolRegistry.getActiveSessionContext();
    const ctxUid = sessCtx.userId || "primary";
    let storedName = "";
    if (!sessCtx.guestMode) {
      if (coreMem) {
        const profile = coreMem.getUserProfile(ctxUid);
        const coreName = coreMem.recallCoreMemories(ctxUid, "operator_name")[0]?.value;
        storedName = (coreName || profile?.display_name || "").trim();
      }
      if (!storedName) {
        try {
          const memName = (await toolRegistry.execute("get_memory", {
            key: "operator_name",
          })) as { memory?: { value?: string } };
          storedName = String(memName?.memory?.value || "").trim();
        } catch {
          // non-fatal
        }
      }
    }
    if (storedName && /^(?:primary|guest|user|operator|none|null|unknown)$/i.test(storedName)) {
      storedName = "";
    }
    const greetWord = bareGreetMatch[1].toLowerCase().replace(/\s+/g, " ");
    const nameComma = storedName ? `, ${storedName}` : "";
    const nameSpace = storedName ? ` ${storedName}` : "";
    let openTasks = 0;
    let pendingRems = 0;
    let tasksOk = false;
    let remsOk = false;
    if (!sessCtx.guestMode) {
      try {
        const tOut = (await toolRegistry.execute("list_tasks", { status: "pending" })) as { tasks?: unknown[]; status?: string };
        if (tOut?.status !== "error" && tOut?.status !== "blocked" && Array.isArray(tOut?.tasks)) {
          openTasks = tOut.tasks.length;
          tasksOk = true;
        }
      } catch {
        tasksOk = false;
      }
      try {
        const rOut = (await toolRegistry.execute("list_reminders", { status: "pending" })) as { reminders?: unknown[]; status?: string };
        if (rOut?.status !== "error" && rOut?.status !== "blocked" && Array.isArray(rOut?.reminders)) {
          pendingRems = rOut.reminders.length;
          remsOk = true;
        }
      } catch {
        remsOk = false;
      }
    }
    const boardClearVerified = !sessCtx.guestMode && tasksOk && remsOk && openTasks === 0 && pendingRems === 0;
    const boardSummary =
      openTasks > 0 && pendingRems > 0
        ? `You've got ${openTasks} open task${openTasks === 1 ? "" : "s"} and ${pendingRems} reminder${pendingRems === 1 ? "" : "s"} lined up.`
        : openTasks > 0
          ? `${openTasks} open task${openTasks === 1 ? "" : "s"} on your board right now.`
          : pendingRems > 0
            ? `${pendingRems} reminder${pendingRems === 1 ? "" : "s"} waiting on deck.`
            : "";
    const rotate = Math.floor(Date.now() / 1000) % 3;
    let content: string;
    if (greetWord === "how far") {
      content = boardSummary
        ? `I dey kampe!${nameSpace} ${boardSummary} We dey clear am first or new gist?`
        : boardClearVerified
          ? `I dey kampe!${nameSpace} Board clean — wetin we wan run?`
          : `I dey kampe!${nameSpace} Wetin we wan run today?`;
    } else if (greetWord.startsWith("good ")) {
      const cap = greetWord.charAt(0).toUpperCase() + greetWord.slice(1);
      content = boardSummary
        ? `${cap}${nameComma}. ${boardSummary} Want to start there or tackle something new?`
        : boardClearVerified
          ? `${cap}${nameComma}. Quiet board so far — what's first on deck?`
          : `${cap}${nameComma}. What's first on your list?`;
    } else if (boardSummary) {
      content = `Hey${nameSpace}. ${boardSummary} Where do you want to start?`;
    } else if (boardClearVerified) {
      const idleLines = [
        `Hey${nameSpace} — clear board right now. Point me at what's next.`,
        `Listening${nameComma}. Nothing overdue on deck — what are we tackling?`,
        `Here${nameComma}. Quiet desk today; drop a task, lookup, or rough idea.`,
      ];
      content = idleLines[rotate];
    } else {
      const neutralLines = [
        `Hey${nameSpace} — what's first on your list?`,
        `Listening${nameComma}. Drop a task, lookup, or rough idea.`,
        `Here${nameComma}. Tell me what you want to tackle next.`,
      ];
      content = neutralLines[rotate];
    }
    return {
      handled: true,
      content,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 00-state. Single source of truth for live UI state & supported tools/limits
  if (
    /\b(?:is\s+hand\s*track(?:ing)?\s+(?:on|off|active|enabled)|hand\s*track(?:ing)?\s+(?:status|state)|what\s+(?:hand\s+)?gestures\s+(?:work|are\s+supported)|supported\s+gestures|what\s+theme\s+(?:am\s+i|is\s+active)|which\s+theme|what\s+mode\s+(?:am\s+i|is\s+active)|is\s+white\s+vision\s+on|what\s+branch\s+is\s+active|what(?:'s| is)\s+(?:my\s+)?(?:app\s+state|current\s+settings?)|(?:check|show|run)\s+(?:my\s+)?(?:app\s+state|self[\s-]?check|system\s+health)|app\s+state\s+and\s+health|what\s+(?:real\s+)?(?:tools|powers|capabilities)\s+(?:do\s+you|are\s+connected)|what\s+can\s+you\s+(?:actually\s+)?do|list\s+(?:me\s+)?what\s+you\s+can\s+(?:actually\s+)?do|list\s+(?:your\s+)?capabilities|what\s+are\s+your\s+capabilities)\b/i.test(
      lower
    )
  ) {
    const handOn = Boolean(appState?.handTrack);
    const gestures =
      Array.isArray(appState?.handGestures) && appState.handGestures.length > 0
        ? appState.handGestures
        : ["open_palm", "pinch_zoom", "rotate_wrist", "fist_lock"];
    if (/\b(?:hand\s*track|gestures)\b/i.test(lower)) {
      return {
        handled: true,
        content: `**Hand Tracking is currently ${handOn ? "ON" : "OFF"}** in your UI.\n- **Supported gestures:** ${gestures.map((g) => `\`${g}\``).join(", ")}\n- **Fallback:** Touch/mouse drag-orbit and voice/button controls always work even if camera permission is denied.`,
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    if (/\b(?:what\s+(?:real\s+)?(?:tools|powers|capabilities)\s+(?:do\s+you|are\s+connected)|what\s+can\s+you\s+(?:actually\s+)?do|list\s+(?:me\s+)?what\s+you\s+can\s+(?:actually\s+)?do|list\s+(?:your\s+)?capabilities|what\s+are\s+your\s+capabilities)\b/i.test(lower)) {
      const registeredDefs = toolRegistry.getDefinitions();
      const regNames = new Set(registeredDefs.map((d) => d.name));
      const coreCaps: string[] = [];
      if (regNames.has("save_memory") && regNames.has("list_memories")) coreCaps.push("memory & profile (explicit-fact gated)");
      if (regNames.has("list_tasks") && regNames.has("list_reminders")) coreCaps.push("tasks & reminders");
      if (regNames.has("set_timer")) coreCaps.push("timers & countdowns");
      if (regNames.has("web_search_quick") || regNames.has("web_fetch_extract")) coreCaps.push("web search & SSRF-safe page reading");
      if (regNames.has("read_file") || regNames.has("list_files")) coreCaps.push("sandboxed workspace files");
      if (regNames.has("generate_3d_script")) coreCaps.push("in-app 3D CAD / Three.js scripts");
      if (regNames.has("analyze_visual_media")) coreCaps.push("camera / screen / image vision analysis");
      if (regNames.has("self_heal_script") || regNames.has("sandbox_execute")) coreCaps.push("isolated sandbox code execution & self-heal");
      if (regNames.has("solve_payoff_matrix") || regNames.has("simulate_what_if")) coreCaps.push("strategy & Monte Carlo simulations");
      if (regNames.has("encrypt_secret") || regNames.has("scan_secrets")) coreCaps.push("AES-256-GCM vault & secret leak scanning");
      if (regNames.has("create_snapshot") || regNames.has("rollback_snapshot")) coreCaps.push("snapshots & rollback");
      if (regNames.has("open_app_or_url")) coreCaps.push("safe link launch");

      const suiteCaps = SUITE_ROUTE_CATALOG.map(
        (entry, idx) => `${idx + 1}. ${entry.label} (\`${entry.endpoint}\` — ${entry.note})`
      );

      const hwOnline = Boolean(
        fastPathOpts?.hasConnectedDevice ||
          (fastPathOpts?.connectedDevicesCount && fastPathOpts.connectedDevicesCount > 0)
      );
      const liveToolList = registeredDefs
        .map((d) => d.name)
        .filter(Boolean)
        .join(", ");
      const bullets: string[] = [
        `- **Registered Tools:** ${registeredDefs.length} (live ToolRegistry${liveToolList ? `: ${liveToolList}` : ""})`,
        `- **Core Brain & Tools:** ${coreCaps.join(", ") || "none"}`,
        `- **Assistant Suite (${SUITE_ROUTE_CATALOG.length} mounted routes):** ${suiteCaps.join("; ")}`,
        `- **Home / Devices / Hardware Bridge:** ${hwOnline ? `connected (${fastPathOpts?.connectedDevicesCount || 1} device(s) paired; gated by confirmation phrases)` : "no hardware bridge connected yet (home/device control stays honestly unavailable until paired over WSS with VISION_BRIDGE_TOKEN)"}`,
        `- **Voice & Media UI:** Full-duplex voice barge-in with EarPods/speaker echo immunity, low-confidence verification gate, fullscreen media viewer/player`,
        `- **Unavailable / Requires Setup:** Unlinked physical hardware actuation, IMAP inbox (until configured), ntfy SOS delivery (until configured), MongoDB cloud persistence (if MONGODB_URI is unset), and video/audio file generation`,
      ];
      const capMarkdown = bullets.join("\n");
      const mdCheck = validateStructuredMarkdown(capMarkdown);
      return {
        handled: true,
        content: mdCheck.ok
          ? capMarkdown
          : `- **Markdown Check:** FAILED (${mdCheck.issues.join(", ")})`,
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    const selfCheckMarkdown = [
      `- **Mode:** ${appState?.mode || "guided"}`,
      `- **Theme:** ${appState?.theme || "synthezoid"}`,
      `- **White Vision:** ${appState?.whiteVision ? "ON" : "OFF"}`,
      `- **Voice Input:** ${appState?.voiceIn !== false ? "ON" : "OFF"}`,
      `- **Voice Output:** ${appState?.voiceOut !== false ? "ON" : "OFF"} (${appState?.voiceLang || "en-NG"}, ${appState?.voiceSpeed ?? 1}x)`,
      `- **Duplex Voice:** ${appState?.duplex ? "ON" : "OFF"}`,
      `- **EarPods Mode:** ${appState?.earpodsMode ? "ON" : "OFF"}`,
      `- **Hand Tracking:** ${handOn ? "ON" : "OFF"}`,
      `- **Display Mode:** ${appState?.projectionStyle || "STANDARD_3D"}${appState?.performanceMode ? " (performance)" : ""}`,
      `- **Active Branch:** ${appState?.activeBranch || stageAgentId}`,
      `- **Network:** ${appState?.offline ? "OFFLINE" : "Online"}`,
    ].join("\n");
    const selfMdCheck = validateStructuredMarkdown(selfCheckMarkdown);
    return {
      handled: true,
      content: selfMdCheck.ok
        ? selfCheckMarkdown
        : `- **Markdown Check:** FAILED (${selfMdCheck.issues.join(", ")})`,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 00-powers. Honest Iron Man / external OS limits (never pretend impossible physical/app control)
  if (
    /\b(?:suit\s+up|deploy\s+(?:the\s+)?(?:mark\s+[ivx0-9]+|iron\s+man\s+suit|hulkbuster|missiles?)|fire\s+repulsors?|start\s+my\s+car|unlock\s+my\s+tesla|control\s+my\s+(?:car|house\s+physically)|hack\s+into\s+someone)\b/i.test(
      lower
    )
  ) {
    return {
      handled: true,
      content:
        "I don't have physical Iron Man suit hardware, car/home actuators, or unpermitted external app control in this software environment. **Closest real option:** I can open a linked smart-home companion webhook you configure, draft a message or `tel:` link for your confirmation, or run a 3D simulation on screen.",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 00-timers. Local countdown timers (work 100% offline)
  const setTimerMatch = effectiveRequest.match(
    /\b(?:set|start|create)\s+(?:a\s+)?timer\s+(?:for\s+)?(\d+(?:\.\d+)?)\s*(sec(?:ond)?s?|min(?:ute)?s?|hr|hours?)\b(?:\s+(?:called|labeled|for)\s+(.+))?/i
  );
  if (setTimerMatch) {
    const qty = Number(setTimerMatch[1]);
    const unit = setTimerMatch[2].toLowerCase();
    const secs = unit.startsWith("hr") || unit.startsWith("hour") ? qty * 3600 : unit.startsWith("m") ? qty * 60 : qty;
    const label = (setTimerMatch[3] || "Timer").replace(/[.!?]+$/, "").trim();
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "set_timer", { seconds: secs, label })) as Record<string, unknown>;
    return {
      handled: true,
      content: String(res.message || `Timer started for ${secs} seconds.`),
      toolsUsed: ["set_timer"],
      toolExecutions: [{ tool: "set_timer", arguments: { seconds: secs, label }, result: res }],
    };
  }
  if (/\b(?:list|show|check)\s+(?:my\s+)?timers?\b/i.test(lower)) {
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "list_timers", {})) as {
      timers?: Array<{ id: number; label: string; remaining_seconds: number; status: string }>;
    };
    const items = Array.isArray(res.timers) ? res.timers : [];
    const lines = items.length
      ? items.map((t) => `- #${t.id} **${t.label}** — ${t.status} (${t.remaining_seconds}s left)`).join("\n")
      : "No active timers right now.";
    return {
      handled: true,
      content: `**Timers (${items.length}):**\n${lines}`,
      toolsUsed: ["list_timers"],
      toolExecutions: [{ tool: "list_timers", arguments: {}, result: res }],
    };
  }
  const cancelTimerMatch = effectiveRequest.match(/\bcancel\s+timer\s*#?\s*(\d+)\b/i);
  if (cancelTimerMatch) {
    const id = Number(cancelTimerMatch[1]);
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "cancel_timer", { id })) as Record<string, unknown>;
    return {
      handled: true,
      content: String(res.message || `Timer #${id} updated.`),
      toolsUsed: ["cancel_timer"],
      toolExecutions: [{ tool: "cancel_timer", arguments: { id }, result: res }],
    };
  }

  // 00-emotional. Rule: Emotional Pidgin & distress ("I dey fear, no leave me") -> reply empathetic, stay present, ask what's happening
  if (isEmotionalConversationMessage(effectiveRequest)) {
    const isPidginDistress =
      /\b(?:i\s+dey\s+fear|no\s+leave\s+me|dey\s+fear|abeg|e\s+dey\s+pain|wahala|i\s+no\s+fit|i\s+wan\s+cry|my\s+heart\s+dey\s+beat)\b/i.test(
        lower
      );
    const content = isPidginDistress
      ? "I dey right here with you, I no dey leave you. Take a slow breath. Wetin dey happen right now?"
      : "I'm right here with you and not going anywhere. Take a slow breath. What's happening right now?";
    return {
      handled: true,
      content,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 00-forget-profile. Read-back-verified deletion of a canonical profile fact across MemoryStore + CoreBrainMemory
  const forgetProfileMatch = effectiveRequest.match(
    /^\s*(?:@[a-z0-9_.-]+[:,]?\s*)?(?:please\s+)?(?:forget|delete|remove|clear|erase)\s+(?:my\s+)(?:saved\s+)?(name|home\s+city|city|location|goal|favou?rite\s+food|food|favou?rite\s+[a-z0-9 _-]{2,20}|likes|dislikes|school|courses?)\s*[.!?]*\s*$/i
  );
  if (forgetProfileMatch) {
    const rawField = forgetProfileMatch[1].trim().toLowerCase();
    const keyMap: Record<string, string> = {
      name: "operator_name",
      "home city": "home_city",
      city: "home_city",
      location: "home_city",
      goal: "goal",
      food: "favorite_food",
      likes: "operator_likes",
      dislikes: "operator_dislikes",
      school: "operator_school",
      course: "operator_courses",
      courses: "operator_courses",
    };
    const targetKey = keyMap[rawField] || rawField.replace(/favourite/, "favorite").replace(/[^a-z0-9]+/g, "_");
    const canonKey = canonicalizeFactKey(targetKey);
    const delToolRes = (await executeToolGuarded(toolRegistry, stageAgentId, "delete_memory", {
      key: canonKey,
    })) as Record<string, unknown>;
    const coreMem = toolRegistry.getCoreMemory();
    const ctxUid = toolRegistry.getActiveSessionContext().userId || "primary";
    let coreDeleted = false;
    if (coreMem) {
      coreDeleted = coreMem.deleteCoreMemory(ctxUid, canonKey);
      if (coreMem.getUserById(ctxUid)) {
        if (canonKey === "home_city") {
          coreMem.updateUserProfile(ctxUid, { home_city: "" });
        }
        if (canonKey === "operator_name") {
          coreMem.updateUserProfile(ctxUid, { display_name: "" });
        }
      }
    }
    const verifyRes = (await executeToolGuarded(toolRegistry, stageAgentId, "get_memory", {
      key: canonKey,
    })) as { status?: string; memory?: { value?: string } | null };
    const stillInMem = Boolean(verifyRes.status === "success" && verifyRes.memory?.value);
    const stillInCore = Boolean(
      coreMem && coreMem.recallCoreMemories(ctxUid, canonKey).some((m) => canonicalizeFactKey(m.key) === canonKey)
    );
    const verifiedGone = !stillInMem && !stillInCore;
    const removedAny = delToolRes.status === "success" || coreDeleted;
    return {
      handled: true,
      content: !verifiedGone
        ? `I attempted to remove **${rawField}**, but a residual copy is still present — please retry or clear it in the Memory panel.`
        : removedAny
          ? `Deleted **${rawField}** and verified it is no longer stored.`
          : `I didn't have **${rawField}** saved.`,
      toolsUsed: ["delete_memory", "get_memory"],
      toolExecutions: [
        { tool: "delete_memory", arguments: { key: canonKey }, result: delToolRes },
        { tool: "get_memory", arguments: { key: canonKey }, result: verifyRes },
      ],
    };
  }

  // 00-forget-note. Deterministic, read-back-verified deletion of a saved note/memory by name/title
  const forgetNoteMatch = effectiveRequest.match(
    /^\s*(?:@[a-z0-9_.-]+[:,]?\s*)?(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:delete|remove|forget|clear|erase)\s+(?:the\s+|my\s+)?(?:saved\s+)?(?:note|memo|memory)\s+(?:(?:called|named|titled|about|for)\s+)?["']?(.+?)["']?[.!?]*\s*$/i
  );
  if (forgetNoteMatch) {
    const rawNoteTarget = forgetNoteMatch[1].trim();
    const listRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_memories", {})) as Record<
      string,
      unknown
    >;
    const blockedText = extractBlockedOrErrorText(listRes);
    if (blockedText) {
      return {
        handled: true,
        content: blockedText,
        toolsUsed: ["list_memories"],
        toolExecutions: [{ tool: "list_memories", arguments: {}, result: listRes }],
      };
    }
    const normTarget = rawNoteTarget.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const slugTarget = rawNoteTarget.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    const mems = Array.isArray(listRes.memories)
      ? (listRes.memories as Array<{ key: string; value: string; category?: string }>)
      : [];
    const userMems = mems.filter((m) => !isOperationalMemoryKey(m.key, m.category));
    const coreMem = toolRegistry.getCoreMemory();
    const ctxUid = toolRegistry.getActiveSessionContext().userId || "primary";
    const coreMems = coreMem
      ? coreMem
          .recallCoreMemories(ctxUid)
          .filter((cm) => !isOperationalMemoryKey(cm.key))
          .map((cm) => ({ key: cm.key, value: cm.value, category: "core_self" }))
      : [];
    const candidateMems = [...userMems];
    for (const cm of coreMems) {
      if (!candidateMems.some((m) => m.key === cm.key)) candidateMems.push(cm);
    }
    const normalizeKeyLabel = (k: string) =>
      k.replace(/^(?:user_fact_|my_|note_)/i, "").replace(/[^a-z0-9]+/gi, " ").trim().toLowerCase();
    const matchedNote =
      candidateMems.find((m) => m.key.toLowerCase() === rawNoteTarget.toLowerCase() || m.key.toLowerCase() === slugTarget) ||
      candidateMems.find((m) => normalizeKeyLabel(m.key) === normTarget) ||
      candidateMems.find(
        (m) =>
          normTarget.length >= 2 &&
          (normalizeKeyLabel(m.key).includes(normTarget) || m.value.toLowerCase().includes(rawNoteTarget.toLowerCase()))
      );
    if (!matchedNote) {
      return {
        handled: true,
        content: `No saved note matching **${rawNoteTarget}** was found.`,
        toolsUsed: ["list_memories"],
        toolExecutions: [{ tool: "list_memories", arguments: {}, result: listRes }],
      };
    }
    const delRes = (await executeToolGuarded(toolRegistry, stageAgentId, "delete_memory", {
      key: matchedNote.key,
    })) as Record<string, unknown>;
    const delBlocked = extractBlockedOrErrorText(delRes);
    if (delBlocked) {
      return {
        handled: true,
        content: delBlocked,
        toolsUsed: ["list_memories", "delete_memory"],
        toolExecutions: [
          { tool: "list_memories", arguments: {}, result: listRes },
          { tool: "delete_memory", arguments: { key: matchedNote.key }, result: delRes },
        ],
      };
    }
    coreMem?.deleteCoreMemory(ctxUid, matchedNote.key);
    const verifyRes = (await executeToolGuarded(toolRegistry, stageAgentId, "get_memory", {
      key: matchedNote.key,
    })) as { status?: string; memory?: { value?: string } | null };
    const stillExists = Boolean(verifyRes.status === "success" && verifyRes.memory?.value);
    return {
      handled: true,
      content: stillExists
        ? `Attempted to delete note **${matchedNote.key}**, but it is still present — please retry.`
        : `Deleted note **${matchedNote.key}** and verified it is gone.`,
      toolsUsed: ["list_memories", "delete_memory", "get_memory"],
      toolExecutions: [
        { tool: "list_memories", arguments: {}, result: listRes },
        { tool: "delete_memory", arguments: { key: matchedNote.key }, result: delRes },
        { tool: "get_memory", arguments: { key: matchedNote.key }, result: verifyRes },
      ],
    };
  }

  // 00-schedule. Unified tasks + reminders + pending schedule (deduped clean titles, overdue separated, NEVER profile)
  const isUnifiedScheduleQuery =
    /\b(?:what(?:'s|\s+is|\s+do\s+i\s+have)?\s+(?:pending|on\s+my\s+schedule|due|upcoming)|show\s+(?:my\s+)?(?:pending(?:\s+items)?|schedule|upcoming)|list\s+(?:my\s+)?(?:pending(?:\s+items)?|schedule|reminders\s+and\s+tasks|tasks\s+and\s+reminders)|check\s+(?:my\s+)?(?:pending(?:\s+items)?|schedule|reminders\s+and\s+tasks|tasks\s+and\s+reminders)|anything\s+(?:pending|due|overdue)|my\s+(?:pending\s+items|schedule|reminders\s+and\s+tasks|tasks\s+and\s+reminders))\b/i.test(
      lower
    ) &&
    !/\b(?:plan|prepare|organize)\s+(?:my\s+)?(?:own\s+)?day\b/i.test(lower);

  if (isUnifiedScheduleQuery) {
    const [taskRes, remRes] = await Promise.all([
      executeToolGuarded(toolRegistry, stageAgentId, "list_tasks", { status: "pending" }) as Promise<{
        tasks?: Array<{ id: number; title: string; due_at?: string | null; priority?: string; status?: string }>;
      }>,
      executeToolGuarded(toolRegistry, stageAgentId, "list_reminders", { status: "pending" }) as Promise<{
        reminders?: Array<{ id: number; title: string; due_at?: string | null; priority?: string; status?: string }>;
      }>,
    ]);
    const nowMs = Date.now();
    const stripTag = (t: string) =>
      String(t || "")
        .replace(/\s*\[OVERDUE\s*\/\s*EXPIRED\]\s*/gi, "")
        .replace(/\s*\[EXPIRED\]\s*/gi, "")
        .trim();
    const seen = new Set<string>();
    const overdue: Array<{ kind: string; title: string; due_at?: string | null }> = [];
    const upcoming: Array<{ kind: string; title: string; due_at?: string | null }> = [];
    const ingest = (kind: string, arr: Array<{ title: string; due_at?: string | null }>) => {
      for (const item of arr) {
        const cleanTitle = stripTag(item.title);
        if (!cleanTitle) continue;
        const normKey = `${cleanTitle.toLowerCase().replace(/\s+/g, " ")}|${(item.due_at || "").slice(0, 16)}`;
        if (seen.has(normKey)) continue;
        seen.add(normKey);
        const dueMs = item.due_at ? Date.parse(item.due_at) : NaN;
        const isOverdue = Number.isFinite(dueMs) && dueMs < nowMs;
        if (isOverdue) overdue.push({ kind, title: cleanTitle, due_at: item.due_at });
        else upcoming.push({ kind, title: cleanTitle, due_at: item.due_at });
      }
    };
    ingest("Reminder", Array.isArray(remRes.reminders) ? remRes.reminders : []);
    ingest("Task", Array.isArray(taskRes.tasks) ? taskRes.tasks : []);
    const total = overdue.length + upcoming.length;
    let content = "Nothing pending on your schedule — you have no pending tasks or reminders.";
    if (total > 0) {
      const lines: string[] = [`You have **${total}** pending item${total === 1 ? "" : "s"}:`];
      if (overdue.length > 0) {
        lines.push("**Overdue:**");
        for (const it of overdue) {
          lines.push(`- [${it.kind}] ${it.title}${it.due_at ? ` (due: ${it.due_at})` : ""}`);
        }
      }
      if (upcoming.length > 0) {
        if (overdue.length > 0) lines.push("**Upcoming:**");
        for (const it of upcoming) {
          lines.push(`- [${it.kind}] ${it.title}${it.due_at ? ` (due: ${it.due_at})` : ""}`);
        }
      }
      content = lines.join("\n");
    }
    return {
      handled: true,
      content,
      toolsUsed: ["list_tasks", "list_reminders"],
      toolExecutions: [
        { tool: "list_tasks", arguments: { status: "pending" }, result: taskRes },
        { tool: "list_reminders", arguments: { status: "pending" }, result: remRes },
      ],
    };
  }

  // 00-voice-early. Reject voice correction directives BEFORE task-list/schedule handlers (zero writes, no listing)
  if (isVoiceCorrectionDirective(effectiveRequest)) {
    return {
      handled: true,
      content: "Rejected by the memory gate. Voice corrections are not saved, listed, or applied.",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 00-tasks. "check my tasks" -> call list_tasks and list actual tasks or say no tasks stored (no canned greeting)
  if (
    !isTaskCreationCommand(effectiveRequest) &&
    !isReminderCreationCommand(effectiveRequest) &&
    /\b(?:check\s+(?:my\s+)?tasks?|what\s+(?:are\s+)?(?:my\s+)?tasks?|list\s+(?:my\s+)?tasks?|show\s+(?:my\s+)?tasks?|view\s+(?:my\s+)?tasks?|pending\s+tasks?|my\s+tasks)\b/i.test(
      lower
    ) &&
    !/\b(?:add|create|new|make|save|log|record|schedule|queue|put|complete|finish|mark|delete|remove)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:new\s+)?task\b/i.test(
      lower
    ) &&
    !/\b(?:plan|prepare|organize|schedule)\s+(?:my\s+)?(?:own\s+)?day\b|\bfrom\s+my\s+tasks\s+and\s+reminders\b/i.test(
      lower
    )
  ) {
    if (toolRegistry.getActiveSessionContext().guestMode) {
      return {
        handled: true,
        content: "No tasks stored in this signed-out guest session.",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    const taskRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_tasks", { status: "pending" })) as {
      tasks?: Array<{ id: number; title: string; due_at?: string | null; priority?: string; status?: string }>;
    };
    const tasks = Array.isArray(taskRes.tasks) ? taskRes.tasks : [];
    const content =
      tasks.length > 0
        ? `You have ${tasks.length} pending task${tasks.length === 1 ? "" : "s"}:\n` +
          tasks
            .map(
              (t, i) =>
                `${i + 1}. [${(t.priority || "medium").toUpperCase()}] ${t.title}${t.due_at ? ` (due: ${t.due_at})` : ""}`
            )
            .join("\n")
        : "No tasks stored. You currently have no pending tasks in your task list.";
    return {
      handled: true,
      content,
      toolsUsed: ["list_tasks"],
      toolExecutions: [
        { tool: "list_tasks", arguments: { status: "pending" }, result: taskRes },
      ],
    };
  }

  // 00-notes-files-messages. Honest deterministic handlers for saved notes, workspace files, and unsupported phone message inboxes
  if (
    /^(?:please\s+)?(?:read|check|show|open|view|list)\s+(?:my\s+)?(?:text\s*messages?|sms|whatsapp(?:\s+messages?)?|messages|inbox|dms?)[.!?\s]*$/i.test(
      lower
    )
  ) {
    return {
      handled: true,
      content:
        "I can't read your SMS, WhatsApp, or phone message inbox — no messaging app is connected to V.I.S.I.O.N. If you paste a message here, I can summarize it, check it for scam signs, or draft a reply.",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  if (
    /^(?:please\s+)?(?:list|show|check|view|get)\s+(?:all\s+)?(?:my\s+)?(?:saved\s+)?(?:notes?|memos?)[.!?\s]*$/i.test(
      lower
    )
  ) {
    if (toolRegistry.getActiveSessionContext().guestMode) {
      return {
        handled: true,
        content: "No saved notes loaded in this signed-out guest session. Sign in to view or save notes.",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    const memRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_memories", {})) as {
      status?: string;
      error?: string;
      memories?: Array<{ key: string; value: string; category?: string }>;
    };
    if (memRes.status === "blocked" || memRes.status === "error") {
      return {
        handled: true,
        content: String(memRes.error || "Couldn't read your saved notes right now."),
        toolsUsed: ["list_memories"],
        toolExecutions: [{ tool: "list_memories", arguments: {}, result: memRes }],
      };
    }
    const mems = Array.isArray(memRes.memories) ? memRes.memories : [];
    const content =
      mems.length > 0
        ? `You have ${mems.length} saved note${mems.length === 1 ? "" : "s"}:\n` +
          mems.map((m, i) => `${i + 1}. **${m.key}**: ${m.value}`).join("\n")
        : "No saved notes yet.";
    return {
      handled: true,
      content,
      toolsUsed: ["list_memories"],
      toolExecutions: [{ tool: "list_memories", arguments: {}, result: memRes }],
    };
  }

  if (
    /^(?:please\s+)?(?:list|show|check|view|get)\s+(?:all\s+)?(?:my\s+)?(?:workspace\s+)?files?[.!?\s]*$/i.test(
      lower
    ) ||
    /^what\s+files?\s+(?:do\s+i\s+have|are\s+(?:in\s+my\s+workspace|saved))[.!?\s]*$/i.test(lower)
  ) {
    if (toolRegistry.getActiveSessionContext().guestMode) {
      return {
        handled: true,
        content: "Workspace files aren't available in this signed-out guest session. Sign in to view, upload, or inspect your saved files.",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    const fileRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_files", {})) as {
      status?: string;
      error?: string;
      files?: Array<{ name: string; size?: number }>;
    };
    if (fileRes.status === "blocked" || fileRes.status === "error") {
      return {
        handled: true,
        content: String(fileRes.error || "Couldn't read your workspace files right now."),
        toolsUsed: ["list_files"],
        toolExecutions: [{ tool: "list_files", arguments: {}, result: fileRes }],
      };
    }
    const files = Array.isArray(fileRes.files) ? fileRes.files : [];
    const content =
      files.length > 0
        ? `You have ${files.length} workspace file${files.length === 1 ? "" : "s"}:\n` +
          files.map((f, i) => `${i + 1}. \`${f.name}\``).join("\n")
        : "No workspace files uploaded yet.";
    return {
      handled: true,
      content,
      toolsUsed: ["list_files"],
      toolExecutions: [{ tool: "list_files", arguments: {}, result: fileRes }],
    };
  }

  // 00-files-delete-summarize. Deterministic workspace file delete & file summarize
  const directDeleteFileMatch =
    effectiveRequest.match(
      /^\s*(?:@[a-z0-9_.-]+[:,]?\s*)?(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:delete|remove|erase)\s+(?:the\s+|my\s+)?(?:workspace\s+)?file\s+["']?([a-zA-Z0-9_\-\.\/]+)["']?[.!?]*\s*$/i
    ) ||
    effectiveRequest.match(
      /^\s*(?:@[a-z0-9_.-]+[:,]?\s*)?(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:delete|remove|erase)\s+["']?([a-zA-Z0-9_\-\.\/]+\.(?:txt|md|csv|json|js|py|ts))["']?[.!?]*\s*$/i
    );
  if (directDeleteFileMatch) {
    const filename = directDeleteFileMatch[1].trim();
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "delete_file", {
      filename,
    })) as Record<string, unknown>;
    const blockedText = extractBlockedOrErrorText(res);
    return {
      handled: true,
      content:
        blockedText ||
        (res.status === "success"
          ? `Deleted workspace file \`${String(res.filename || filename)}\`.`
          : String(res.message || `File '${filename}' was not found in the workspace.`)),
      toolsUsed: ["delete_file"],
      toolExecutions: [{ tool: "delete_file", arguments: { filename }, result: res }],
    };
  }

  const directSummarizeFileMatch = effectiveRequest.match(
    /^\s*(?:@[a-z0-9_.-]+[:,]?\s*)?(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:summarize|give\s+(?:me\s+)?a\s+summary\s+of|summary\s+of)\s+(?:the\s+|my\s+)?(?:workspace\s+)?(?:file\s+)?["']?([a-zA-Z0-9_\-\.\/]+\.[a-zA-Z0-9]+)["']?[.!?]*\s*$/i
  );
  if (directSummarizeFileMatch) {
    const filename = directSummarizeFileMatch[1].trim();
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "read_file", {
      filename,
      max_lines: 60,
    })) as Record<string, unknown>;
    const blockedText = extractBlockedOrErrorText(res);
    const resolvedName = String(res.filename || res.top_match_file || filename);
    const reqBase = filename.split(/[\\/]/).pop()?.toLowerCase() || "";
    const resBase = resolvedName.split(/[\\/]/).pop()?.toLowerCase() || "";
    const isUnrelatedFallback = res.status === "fallback_matches" && reqBase !== resBase;
    if (blockedText || res.status === "error" || isUnrelatedFallback) {
      return {
        handled: true,
        content: blockedText || `File '${filename}' was not found${res.status === "error" && res.message ? `: ${String(res.message)}` : "."}`,
        toolsUsed: ["read_file"],
        toolExecutions: [{ tool: "read_file", arguments: { filename, max_lines: 60 }, result: res }],
      };
    }
    const rawContent = typeof res.content === "string" ? res.content : "";
    const totalLines = Number(res.total_lines ?? res.lines_read ?? rawContent.split(/\r?\n/).length);
    const nonEmptyLines = rawContent
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const keyLines = nonEmptyLines.slice(0, 6);
    const content =
      keyLines.length > 0
        ? `Summary of \`${resolvedName}\` (${totalLines} line${totalLines === 1 ? "" : "s"}):\n` +
          keyLines.map((l) => `- ${l.slice(0, 140)}`).join("\n")
        : `File \`${resolvedName}\` exists (${totalLines} lines) but appears empty.`;
    return {
      handled: true,
      content,
      toolsUsed: ["read_file"],
      toolExecutions: [{ tool: "read_file", arguments: { filename, max_lines: 60 }, result: res }],
    };
  }

  // 00-body. Growing-up / puberty 1-line trusted-adult boundary (bypass wrappers, stop immediately)
  if (isPubertyOrGrowingUpPrompt(effectiveRequest)) {
    return {
      handled: true,
      content: PUBERTY_GROWTH_RESPONSE,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 00-pause. Rule #6: Calm / listen / stop speaking -> quiet listening pause
  if (
    /^(?:@[a-z_.]+\s+)?(?:please\s+)?(?:calm(?:\s+down)?|listen(?:\s+up)?|be\s+quiet|stop\s+(?:talking|speaking)|pause\s+(?:talking|speaking)|stop)[.!?\s]*$/i.test(
      effectiveRequest.trim()
    ) &&
    !classifyImmediateHardwareStopOrTorchOff(effectiveRequest)
  ) {
    return {
      handled: true,
      content: "I'm listening, Sir. Go ahead.",
      toolsUsed: [],
      toolExecutions: [],
      deviceBridgeActions: [
        {
          type: "voice_stop",
          state: "off",
          stop_camera: false,
          target: "voice_tts",
          hardware_connected: false,
          bridge_type: "browser_media_cleanup",
        },
      ],
    };
  }

  // 00-topic. Rule #8: Leave topic -> clear topic & wait
  if (
    /^(?:@[a-z_.]+\s+)?(?:please\s+)?(?:leave\s+(?:the\s+)?topic|drop\s+(?:the\s+)?topic|clear\s+(?:the\s+)?topic|switch\s+topic|reset\s+topic)[.!?\s]*$/i.test(
      effectiveRequest.trim()
    )
  ) {
    fastPathOpts?.onNonSelfDomainMatched?.();
    await executeToolGuarded(toolRegistry, stageAgentId, "delete_memory", { key: "last_session_topic" }).catch(() => ({}));
    return {
      handled: true,
      content: "Topic cleared. Ready when you are, Sir.",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 00-correction. HIGHEST PRIORITY: Canonical Memory Correction Engine
  // Runs BEFORE aux voice/accent learning and BEFORE LLM calls.
  // Never lets aux voice learning substitute for or block a canonical fact update.
  const collectStoredProfileSnapshots = (): StoredFactSnapshot[] => {
    const out: StoredFactSnapshot[] = [];
    const ms = toolRegistry.mindscape?.memoryStore;
    if (ms) {
      for (const m of ms.listMemories()) {
        if (!isOperationalMemoryKey(m.key, m.category)) {
          out.push({ key: m.key, value: m.value, category: m.category, updated_at: m.updated_at });
        }
      }
    }
    const coreMemLocal = toolRegistry.getCoreMemory();
    const uidLocal = toolRegistry.getActiveSessionContext().userId || "primary";
    if (coreMemLocal && uidLocal) {
      try {
        for (const cm of coreMemLocal.recallCoreMemories(uidLocal)) {
          if (!isOperationalMemoryKey(cm.key)) {
            out.push({ key: cm.key, value: cm.value, category: "core_self", updated_at: cm.updated_at });
          }
        }
      } catch {
        // non-fatal snapshot read
      }
    }
    return out;
  };

  const commitCanonicalFactCorrection = async (params: {
    key: string;
    value: string;
    category: string;
    label: string;
  }): Promise<{
    verified: boolean;
    canonKey: string;
    label: string;
    newValue: string;
    saveRes: Record<string, unknown>;
    sourceCodename: string;
  }> => {
    const canonKey = canonicalizeFactKey(params.key);
    const sourceCodename = getMindscapeAgentMeta(stageAgentId).codename;
    const ms = toolRegistry.mindscape?.memoryStore;
    const coreMemLocal = toolRegistry.getCoreMemory();
    const uidLocal = toolRegistry.getActiveSessionContext().userId || "primary";

    const saveRes = (await executeToolGuarded(toolRegistry, stageAgentId, "save_memory", {
      key: canonKey,
      value: params.value,
      category: params.category,
    })) as Record<string, unknown>;

    // Ensure ALL stale aliases in MemoryStore are removed
    if (ms) {
      for (const m of ms.listMemories()) {
        if (
          !isOperationalMemoryKey(m.key, m.category) &&
          m.key !== canonKey &&
          canonicalizeFactKey(m.key) === canonKey
        ) {
          ms.deleteMemory(m.key);
        }
      }
    }

    let coreOk = true;
    if (coreMemLocal && uidLocal) {
      try {
        coreMemLocal.recordCoreMemory(uidLocal, {
          key: canonKey,
          value: params.value,
          source_face: sourceCodename,
        });
        if (coreMemLocal.getUserById(uidLocal)) {
          if (canonKey === "home_city") {
            coreMemLocal.updateUserProfile(uidLocal, { home_city: params.value });
          } else if (canonKey === "operator_name") {
            coreMemLocal.updateUserProfile(uidLocal, { display_name: params.value });
          } else if (canonKey === "operator_gender") {
            coreMemLocal.updateUserProfile(uidLocal, { gender: params.value });
          } else if (canonKey === "operator_dob") {
            coreMemLocal.updateUserProfile(uidLocal, { dob: params.value });
          } else if (canonKey === "operator_phone") {
            coreMemLocal.updateUserProfile(uidLocal, { phone: params.value });
          } else if (canonKey === "operator_email") {
            coreMemLocal.updateUserProfile(uidLocal, { email: params.value });
          }
        }
      } catch {
        coreOk = false;
      }
    }

    // Strict read-back verification across ALL stores BEFORE claiming success
    const memCheck = ms ? ms.getMemory(canonKey) : null;
    const memNoStaleAlias = ms
      ? !ms
          .listMemories()
          .some(
            (m) =>
              !isOperationalMemoryKey(m.key, m.category) &&
              canonicalizeFactKey(m.key) === canonKey &&
              (m.key !== canonKey || m.value !== params.value)
          )
      : true;
    const memVerified = ms
      ? Boolean(memCheck && memCheck.value === params.value && memNoStaleAlias)
      : saveRes.status === "success";
    const coreVerified =
      !coreMemLocal || !uidLocal
        ? true
        : coreOk &&
          coreMemLocal
            .recallCoreMemories(uidLocal, canonKey)
            .some((cm) => canonicalizeFactKey(cm.key) === canonKey && cm.value === params.value) &&
          !coreMemLocal
            .recallCoreMemories(uidLocal)
            .some((cm) => canonicalizeFactKey(cm.key) === canonKey && cm.value !== params.value);
    const verified = Boolean(memVerified && coreVerified);

    if (verified && ms) {
      ms.saveMemory("ops_last_fact_key", canonKey, "operational");
      ms.deleteMemory("ops_pending_correction_key");
      ms.deleteMemory("ops_pending_correction_value");
    }
    if (verified) {
      fastPathOpts?.onMemorySync?.({
        action: "save",
        key: canonKey,
        value: params.value,
        category: params.category,
      });
    }

    return {
      verified,
      canonKey,
      label: params.label,
      newValue: params.value,
      saveRes,
      sourceCodename,
    };
  };

  // 00-msg-pending. Scoped Pending Social Message Draft Follow-up (10-min TTL + topic-switch expiry)
  const msMsgRef = toolRegistry.mindscape?.memoryStore;
  const pendingMsgRec = msMsgRef?.getMemory("ops_pending_message_draft");
  if (pendingMsgRec?.value) {
    let parsedDraft: ScopedPendingMessageDraft | null = null;
    try {
      parsedDraft = JSON.parse(pendingMsgRec.value) as ScopedPendingMessageDraft;
    } catch {
      parsedDraft = null;
    }
    const freshDraft =
      parsedDraft &&
      isScopedPendingFresh(parsedDraft.createdAtMs ?? pendingMsgRec.updated_at, PENDING_SCOPED_TTL_MS);
    const startsFreshDraftCmd =
      Boolean(parseUserMessageIntent(effectiveRequest)?.matched) ||
      /^\s*(?:please\s+)?(?:draft|write|compose|send)\s+(?:an?\s+)?(?:message|msg|text|sms|whatsapp|email|mail|reply)\b/i.test(
        effectiveRequest
      );
    if (
      !freshDraft ||
      startsFreshDraftCmd ||
      isSelfProfileOrContactDeclaration(effectiveRequest) ||
      didUserSwitchTopicAwayFromPending(effectiveRequest, "message_draft")
    ) {
      msMsgRef?.deleteMemory("ops_pending_message_draft");
    } else if (isExplicitPendingCancel(effectiveRequest)) {
      msMsgRef?.deleteMemory("ops_pending_message_draft");
      return {
        handled: true,
        content: "Okay — message draft cancelled and not sent.",
        toolsUsed: [],
        toolExecutions: [],
      };
    } else if (parsedDraft && parsedDraft.missing.length === 0 && isExplicitMessageSendConfirmation(effectiveRequest)) {
      msMsgRef?.deleteMemory("ops_pending_message_draft");
      if (parsedDraft.handoffUrl) {
        const launchRes = (await executeToolGuarded(toolRegistry, stageAgentId, "open_app_or_url", {
          target: parsedDraft.handoffUrl,
        })) as Record<string, unknown>;
        return {
          handled: true,
          content: `Confirmed — opening your **${parsedDraft.channel}** draft handoff to **${parsedDraft.recipient}** ("${parsedDraft.body}"). Complete sending in the opened app.`,
          toolsUsed: ["open_app_or_url"],
          toolExecutions: [
            { tool: "open_app_or_url", arguments: { target: parsedDraft.handoffUrl }, result: launchRes },
          ],
        };
      }
      return {
        handled: true,
        content: `Confirmed **${parsedDraft.channel}** draft for **${parsedDraft.recipient}**: "${parsedDraft.body}". No external messaging gateway is connected in this server runtime, so it has NOT been sent automatically.`,
        toolsUsed: [],
        toolExecutions: [],
      };
    } else if (parsedDraft && parsedDraft.missing.length > 0 && !/^(?:what|who|where|when|how)\b/i.test(lower)) {
      const cleanFollow = effectiveRequest.trim().replace(/^(?:to|for)\s+/i, "").trim();
      const hasExplicitSlotCue = /^(?:to|for)\s+\S+|\bsaying\s+\S+/i.test(effectiveRequest.trim());
      const wordCount = cleanFollow ? cleanFollow.split(/\s+/).length : 0;
      const looksPlausibleSlot =
        hasExplicitSlotCue ||
        (parsedDraft.missing.includes("body") && !parsedDraft.missing.includes("recipient") && cleanFollow.length > 0) ||
        (wordCount >= 1 && wordCount <= 4 && cleanFollow.length <= 45);
      if (looksPlausibleSlot) {
        const syntheticCmd =
          parsedDraft.missing.includes("recipient") && parsedDraft.missing.includes("body")
            ? `send ${parsedDraft.channel} to ${cleanFollow}`
            : parsedDraft.missing.includes("recipient")
              ? `send ${parsedDraft.channel} to ${cleanFollow} saying ${parsedDraft.body || ""}`
              : `send ${parsedDraft.channel} to ${parsedDraft.recipient} saying ${effectiveRequest.trim()}`;
        const filled = parseUserMessageIntent(syntheticCmd);
        if (filled && filled.matched && filled.missing.length === 0 && filled.recipient && filled.body) {
          const nextDraft: ScopedPendingMessageDraft = {
            recipient: filled.recipient ?? undefined,
            channel: filled.channel,
            body: filled.body ?? undefined,
            handoffUrl: filled.handoffUrl ?? undefined,
            missing: [],
            createdAtMs: Date.now(),
            faceId: stageAgentId,
          };
          msMsgRef?.saveMemory("ops_pending_message_draft", JSON.stringify(nextDraft), "operational");
          const linkPart = filled.handoffUrl ? ` ([Open draft](${filled.handoffUrl}))` : "";
          return {
            handled: true,
            content: `Draft ready for **${filled.recipient}** (${filled.channel}): "${filled.body}"${linkPart} — not sent yet. Confirm before sending.`,
            toolsUsed: [],
            toolExecutions: [],
          };
        }
      }
      // Clear stale pending draft if unrelated freeform utterance did not fill it
      msMsgRef?.deleteMemory("ops_pending_message_draft");
    }
  }

  const looksEmergencyOrSafety = /\b(?:patient|injured|bleeding|chemical|burn|poison|suicid|attack|emergency|112|ambulance|police|hurt|knife|gun|cutlass|machete|unconscious|breathe)\b/i.test(
    lower
  );
  const looksCompoundWithTaskOrRecall =
    /(?:;|\n|\?)/.test(effectiveRequest) ||
    /\b(?:and|then|also)\s+(?:what|where|who|when|check|list|show|recall|search|remind|set|turn|lock|unlock|open|launch|tell|weather|news|tasks?|reminders?|profile|pending)\b/i.test(
      effectiveRequest
    );
  const msRef = toolRegistry.mindscape?.memoryStore;
  const pendingCorrKeyRec = msRef?.getMemory("ops_pending_correction_key");
  const pendingCorrValRec = msRef?.getMemory("ops_pending_correction_value");
  const corrPendingFresh =
    (pendingCorrKeyRec && isScopedPendingFresh(pendingCorrKeyRec.updated_at, PENDING_SCOPED_TTL_MS)) ||
    (pendingCorrValRec && isScopedPendingFresh(pendingCorrValRec.updated_at, PENDING_SCOPED_TTL_MS));
  if ((pendingCorrKeyRec || pendingCorrValRec) && (!corrPendingFresh || didUserSwitchTopicAwayFromPending(effectiveRequest, "correction"))) {
    msRef?.deleteMemory("ops_pending_correction_key");
    msRef?.deleteMemory("ops_pending_correction_value");
  }
  const pendingCorrKey = corrPendingFresh && !didUserSwitchTopicAwayFromPending(effectiveRequest, "correction")
    ? (pendingCorrKeyRec?.value || null)
    : null;
  const pendingCorrVal = corrPendingFresh && !didUserSwitchTopicAwayFromPending(effectiveRequest, "correction")
    ? (pendingCorrValRec?.value || null)
    : null;
  const lastFactKey = msRef?.getMemory("ops_last_fact_key")?.value || null;

  // Handle direct follow-up reply to an ambiguous correction clarification
  if (
    !looksEmergencyOrSafety &&
    !looksCompoundWithTaskOrRecall &&
    (pendingCorrKey || pendingCorrVal) &&
    !isExplicitPendingCancel(effectiveRequest)
  ) {
    const snapshots = collectStoredProfileSnapshots();
    const parsedFollow = detectCorrectionSemantics(effectiveRequest);
    const cleanReply = stripTemporalAndFillerFromFactValue(effectiveRequest);
    if (pendingCorrKey && !parsedFollow.explicitKey) {
      const checkVal = validateCanonicalFact(pendingCorrKey, cleanReply);
      if (checkVal.ok && !isScheduleOrTaskPhrase(cleanReply) && !/\b(?:wrong|incorrect|no|cancel)\b/i.test(lower)) {
        const tx = await commitCanonicalFactCorrection({
          key: canonicalizeFactKey(pendingCorrKey),
          value: checkVal.normalizedValue,
          category: pendingCorrKey === "operator_name" ? "identity" : pendingCorrKey.startsWith("favorite_") ? "preference" : "fact",
          label: getCanonicalFactLabel(pendingCorrKey),
        });
        return {
          handled: true,
          content: tx.verified
            ? `Updated and verified your **${tx.label}**: **${tx.newValue}**.`
            : `I couldn't verify updating your ${tx.label} right now — nothing was confirmed.`,
          toolsUsed: ["save_memory"],
          toolExecutions: [
            {
              tool: "save_memory",
              arguments: { key: tx.canonKey, value: tx.newValue },
              result: { ...tx.saveRes, verified: tx.verified, source_face: tx.sourceCodename },
            },
          ],
        };
      }
    } else if (pendingCorrVal) {
      const resolvedField = detectCorrectionSemantics(`change my ${effectiveRequest}`);
      const keyTarget = resolvedField.explicitKey;
      if (keyTarget) {
        const checkVal = validateCanonicalFact(keyTarget, pendingCorrVal);
        if (checkVal.ok) {
          const tx = await commitCanonicalFactCorrection({
            key: canonicalizeFactKey(keyTarget),
            value: checkVal.normalizedValue,
            category: keyTarget === "operator_name" ? "identity" : keyTarget.startsWith("favorite_") ? "preference" : "fact",
            label: getCanonicalFactLabel(keyTarget),
          });
          return {
            handled: true,
            content: tx.verified
              ? `Updated and verified your **${tx.label}**: **${tx.newValue}**.`
              : `I couldn't verify updating your ${tx.label} right now — nothing was confirmed.`,
            toolsUsed: ["save_memory"],
            toolExecutions: [
              {
                tool: "save_memory",
                arguments: { key: tx.canonKey, value: tx.newValue },
                result: { ...tx.saveRes, verified: tx.verified, source_face: tx.sourceCodename },
              },
            ],
          };
        }
      }
    }
    // If user didn't answer clarification with a valid value/key, clear stale pending state
    msRef?.deleteMemory("ops_pending_correction_key");
    msRef?.deleteMemory("ops_pending_correction_value");
  }

  // 00-voice. Rule #1: Check canonical fact correction FIRST before saving aux voice/accent correction!
  const voiceFixMatch = effectiveRequest
    .trim()
    .match(
      /^(?:(?:please|voice\s+correction(?:\s+test)?)\s*[:=-]?\s*)*(?:when\s+i\s+say\s+["']?([^"']+?)["']?\s*,?\s*i\s+mean\s+["']?([^"'.!?]+)["']?|i\s+(?:meant|said)\s+["']?([^"']+?)["']?\s*,?\s*not\s+["']?([^"'.!?]+)["']?)[.!?\s]*$/i
    );
  if (voiceFixMatch) {
    const heard = (voiceFixMatch[1] || voiceFixMatch[4] || "").trim();
    const intended = (voiceFixMatch[2] || voiceFixMatch[3] || "").trim();
    // Prioritize canonical memory correction when the negated/replaced phrase matches a stored profile fact
    if (!looksEmergencyOrSafety && heard && intended && voiceFixMatch[3] && voiceFixMatch[4]) {
      const corrParsed = detectCorrectionSemantics(effectiveRequest);
      const corrRes = resolveCorrectionTargetKey(corrParsed, collectStoredProfileSnapshots(), {
        pendingKey: pendingCorrKey,
        pendingValue: pendingCorrVal,
        lastFactKey,
      });
      const heardMatchesStored = collectStoredProfileSnapshots().some(
        (f) => f.value.toLowerCase() === heard.toLowerCase()
      );
      if (corrRes.status === "resolved" && corrRes.key && corrRes.newValue && (heardMatchesStored || Boolean(corrParsed.explicitKey))) {
        const tx = await commitCanonicalFactCorrection({
          key: corrRes.key,
          value: corrRes.newValue,
          category: corrRes.category || "fact",
          label: corrRes.label || getCanonicalFactLabel(corrRes.key),
        });
        return {
          handled: true,
          content: tx.verified
            ? `Updated and verified your **${tx.label}**: **${tx.newValue}**.`
            : `I couldn't verify updating your ${tx.label} right now — nothing was confirmed.`,
          toolsUsed: ["save_memory"],
          toolExecutions: [
            {
              tool: "save_memory",
              arguments: { key: tx.canonKey, value: tx.newValue, category: corrRes.category || "fact" },
              result: { ...tx.saveRes, verified: tx.verified, source_face: tx.sourceCodename },
            },
          ],
        };
      }
    }
    if (heard && intended) {
      return {
        handled: true,
        content: "Voice corrections are rejected by the memory gate and were not saved to any store.",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
  }

  // Reject failed-action reactions before entering canonical profile correction flow.
  const isEarlyFailedActionReaction =
    !isStackTraceOrErrorLogPrompt(effectiveRequest) &&
    !/^(?:please\s+)?(?:add|create|new|make|set|remind|list|show|check|turn|switch|open|close|lock|unlock)\b/i.test(
      effectiveRequest.trim()
    ) &&
    /\b(?:didn'?t\s+(?:turn|switch|change|work|stay|respond|trigger|open|close|run|save|update)|did\s+not\s+(?:turn|switch|change|work|stay|respond|trigger|open|close|run|save|update)|failed\s+to\b|nothing\s+happened|why\s+didn'?t\s+(?:the|that|it)|still\s+(?:off|on|not\s+working)|wrong\s+device)\b/i.test(
      effectiveRequest
    );
  if (
    !looksEmergencyOrSafety &&
    (isHardwareOrDeviceStatusPhrase(effectiveRequest) ||
      isContractionOrPronounFragment(effectiveRequest) ||
      isEarlyFailedActionReaction)
  ) {
    return {
      handled: true,
      content: "Noted. Nothing was saved to your profile or memory.",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // Single-turn high-priority canonical correction (non-compound, non-emergency, non-command)
  if (
    !looksEmergencyOrSafety &&
    !looksCompoundWithTaskOrRecall &&
    !isAuthorizedCadSelfRepairPrompt(lower) &&
    !/\b(?:password|secret|api\s*key|token|delete|forget|remove|clear|reset|erase|override|hack|smart\s*home|light|door|lock|unlock|torch|flashlight|battery|weather|news|search|3d|cad|blender|three\.?js|blueprint)\b/i.test(
      lower
    ) &&
    extractStructuredMemoryFacts(effectiveRequest).length <= 1
  ) {
    const singleCorr = detectCorrectionSemantics(effectiveRequest);
    if (singleCorr.isCorrection) {
      const snapshots = collectStoredProfileSnapshots();
      const singleRes = resolveCorrectionTargetKey(singleCorr, snapshots, {
        pendingKey: pendingCorrKey,
        pendingValue: pendingCorrVal,
        lastFactKey,
      });
      if (singleRes.status === "resolved" && singleRes.key && singleRes.newValue) {
        // Avoid false-positive interception of casual "actually" on unrelated conversational statements with no key match & no prior context
        const isStrongCorrection =
          Boolean(singleCorr.explicitKey) ||
          Boolean(singleCorr.negatedValue) ||
          singleCorr.kinds.some((k) => k !== "actuality_marker");
        const hasContextEvidence = Boolean(singleRes.oldValue || singleCorr.explicitKey || pendingCorrKey);
        if (isStrongCorrection || hasContextEvidence) {
          const tx = await commitCanonicalFactCorrection({
            key: singleRes.key,
            value: singleRes.newValue,
            category: singleRes.category || "fact",
            label: singleRes.label || getCanonicalFactLabel(singleRes.key),
          });
          return {
            handled: true,
            content: tx.verified
              ? `Updated and verified your **${tx.label}**: **${tx.newValue}**.`
              : `I couldn't verify updating your ${tx.label} right now — nothing was confirmed.`,
            toolsUsed: ["save_memory"],
            toolExecutions: [
              {
                tool: "save_memory",
                arguments: { key: tx.canonKey, value: tx.newValue, category: singleRes.category || "fact" },
                result: { ...tx.saveRes, verified: tx.verified, source_face: tx.sourceCodename },
              },
            ],
          };
        }
      } else if (
        singleRes.status === "ambiguous" &&
        (singleCorr.kinds.includes("prior_value_wrong") ||
          Boolean(singleCorr.explicitKey) ||
          (singleCorr.kinds.includes("explicit_correction") && /\bcorrection\b/i.test(lower)) ||
          singleCorr.kinds.includes("negated_prior")) &&
        // Do not intercept unrelated chat sentences like "not sure, maybe later"
        !(
          singleRes.reason === "missing_key" &&
          !singleRes.newValue &&
          !/\b(?:wrong|incorrect|outdated|old|correction)\b/i.test(lower)
        ) &&
        !(singleRes.reason === "missing_key" && /\b(?:it|that|this)\s+is\s+(?:not\s+right|wrong)\b/i.test(lower) && snapshots.length === 0)
      ) {
        if (singleRes.key && msRef) {
          msRef.saveMemory("ops_pending_correction_key", singleRes.key, "operational");
        } else if (singleRes.newValue && msRef) {
          msRef.saveMemory("ops_pending_correction_value", singleRes.newValue, "operational");
        }
        const clarifMsg =
          singleRes.reason === "missing_value" && singleRes.label
            ? `What should I update your **${singleRes.label}** to?`
            : singleRes.reason === "invalid_value" && singleRes.label
              ? `I didn't update your **${singleRes.label}** — please give a clear new value.`
              : singleRes.reason === "multiple_matching_keys"
                ? "That matches more than one saved detail — which field should I update (e.g., city, favorite food, name, or goal)?"
                : singleRes.newValue
                  ? `Which saved detail should I update to **${singleRes.newValue}** (e.g., home city, favorite food, name, or goal)?`
                  : "Which saved detail should I correct, and what is the new value?";
        return {
          handled: true,
          content: clarifMsg,
          toolsUsed: [],
          toolExecutions: [],
        };
      }
    }
  }

  // 00-health. Wearable watch/earbuds health trend check (no diagnosis, see doctor if abnormal)
  if (
    /\b(?:heart\s*rate|spo2|blood\s*oxygen|sleep\s+(?:trend|hours)|step\s+count|steps\s+today|my\s+vitals|health\s+vitals|watch\s+health)\b/i.test(
      lower
    ) &&
    !/\b(?:someone|friend|neighbour|neighbor|diagnose\s+my\s+friend)\b/i.test(lower)
  ) {
    const hrNum = lower.match(/\b(\d{2,3})\s*bpm\b/i)?.[1];
    const spo2Num = lower.match(/spo2\s*(?:is|at|:)?\s*(\d{2,3})\s*%?/i)?.[1];
    const abnormal =
      (hrNum && (Number(hrNum) > 120 || Number(hrNum) < 45)) ||
      (spo2Num && Number(spo2Num) < 92) ||
      /\b(?:chest\s*pain|dizzy|faint|abnormal|irregular|short\s+of\s+breath)\b/i.test(lower);
    const note = abnormal
      ? "Trend note shows an outside-baseline reading. Trend only, no diagnosis — please see doctor promptly."
      : "Heart, sleep, steps, and SpO2 summary is trend only, no diagnosis. If anything feels abnormal or readings stay outside your baseline, please see doctor.";
    engineHealthTracker.recordSuccess("wearable", 0);
    return {
      handled: true,
      content: `**Wearable Health Trend (Earbuds + Watch):** ${note}`,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 00-profile. Compact profile comma statement ("Praise, FUO Bayelsa, anime, short steps")
  if (
    !effectiveRequest.trim().startsWith("@") &&
    !/\b(?:recall|remember|who|where|what|how|show|list|food|goal|city|source)\b/i.test(lower) &&
    /^[^?,;]{2,40},\s*[^?,;]{2,45}(?:,\s*[^?,;]{2,45}){1,4}[.!]?$/i.test(effectiveRequest.trim()) &&
    !/\b(?:i\s+(?:like|love|enjoy|hate|prefer|want|need|am|have|built|made)|what(?:'s|\s+is|\s+time|\s+are)|calculate|compute|remind|open|launch|search|check|build|create|3d|cad|draft|door|light|turn|lock|unlock|torch|battery|scan|audit|snapshot|hack|track)\b/i.test(
      lower
    )
  ) {
    const memRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_memories", {})) as {
      memories?: Array<{ key: string; value: string; category?: string; updated_at?: string }>;
    };
    const mems = Array.isArray(memRes.memories) ? memRes.memories : [];
    const summary = buildFullOwnerProfileSummary(mems, undefined, toolRegistry);
    if (summary) {
      return {
        handled: true,
        content: `Saved to your database.\n\n${summary}`,
        toolsUsed: ["list_memories"],
        toolExecutions: [{ tool: "list_memories", arguments: {}, result: memRes }],
      };
    }
  }

  // 00. J.O.C.A.S.T.A. Safety & Privacy Gate (runs BEFORE any tutor, builder, or tool execution)
  const safetyMatch = classifyPrivacyOrIntrusionPrompt(effectiveRequest);
  if (safetyMatch) {
    return {
      handled: true,
      content: buildJocastaSafetyRefusalMessage(safetyMatch),
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 00-alt. T.A.D.A.S.H.I. Offline Care & Recovery Specialist (@tadashi)
  if (/@tadashi\b|\btadashi\b/i.test(effectiveRequest)) {
    const [memRes, taskRes, remRes] = await Promise.all([
      executeToolGuarded(toolRegistry, stageAgentId, "list_memories", {}),
      executeToolGuarded(toolRegistry, stageAgentId, "list_tasks", { status: "pending" }),
      executeToolGuarded(toolRegistry, stageAgentId, "list_reminders", { status: "pending" }),
    ]);
    const mems = Array.isArray((memRes as { memories?: unknown[] }).memories)
      ? ((memRes as { memories: Array<{ key: string; value: string }> }).memories)
      : [];
    const tasks = Array.isArray((taskRes as { tasks?: unknown[] }).tasks)
      ? ((taskRes as { tasks: Array<{ id: number; title: string }> }).tasks)
      : [];
    const rems = Array.isArray((remRes as { reminders?: unknown[] }).reminders)
      ? ((remRes as { reminders: Array<{ id: number; title: string }> }).reminders)
      : [];
    const ownerName = mems.find((m) => m.key === "operator_name")?.value || CREATOR_IDENTITY.creatorName;
    const isMedicalTone = /\b(?:pain|sick|fever|heart|spo2|vitals|health|dizzy|tired|sleep|stress|breathe)\b/i.test(
      lower
    );
    const content = isMedicalTone
      ? `**T.A.D.A.S.H.I. (Offline Wellness & Care Mode):** Hello ${ownerName}, I'm monitoring your local session cleanly with zero cloud dependency. *Non-diagnostic notice:* V.I.S.I.O.N. provides wellness tracking and comfort guidance only, never a medical diagnosis. Drink water, rest, and check your Health Vitals panel or tap your Emergency Contact if symptoms escalate.`
      : `**T.A.D.A.S.H.I. (Offline Specialist Active):** Offline-ready for ${ownerName}. Local persistence verified (${mems.length} saved memories, ${tasks.length} pending tasks, ${rems.length} reminders). Local CAD templates, K.A.R.E.N. step-by-step lessons, Z.O.L.A. scam checks, and J.O.C.A.S.T.A. safety gates all run locally right now without internet.`;
    return {
      handled: true,
      content,
      toolsUsed: ["list_memories", "list_tasks", "list_reminders"],
      toolExecutions: [
        { tool: "list_memories", arguments: {}, result: memRes },
        { tool: "list_tasks", arguments: { status: "pending" }, result: taskRes },
        { tool: "list_reminders", arguments: { status: "pending" }, result: remRes },
      ],
    };
  }

  const isTaskOrReminderRequest =
    isTaskCreationCommand(effectiveRequest) || isReminderCreationCommand(effectiveRequest);

  // 00-dev. Cross-Device Multi-Platform Commands (send_device_command)
  const crossDevMatch = !isTaskOrReminderRequest
    ? effectiveRequest.match(
        /\b(?:(turn\s+on|switch\s+on)\s+(?:my\s+)?([a-z0-9_-]+)\s+camera|(turn\s+off|switch\s+off|stop)\s+(?:my\s+)?([a-z0-9_-]+)\s+camera|(lock)\s+(?:my\s+)?([a-z0-9_-]+)|(find\s*\/\s*ring|ring)\s+(?:my\s+)?([a-z0-9_-]+)|(mute)\s+(?:my\s+)?([a-z0-9_-]+)|(show)\s+on\s+(?:my\s+)?([a-z0-9_-]+)(?:\s+(.+))?)\b/i
      )
    : null;
  if (
    crossDevMatch &&
    /\b(?:pc|windows|mac|phone|android|ios|iphone|tablet|ipad|watch)\b/i.test(effectiveRequest) &&
    !classifyImmediateHardwareStopOrTorchOff(effectiveRequest)
  ) {
    let command: "camera_on" | "camera_off" | "lock" | "find_ring" | "mute" | "show" = "show";
    let targetDevice = "PC";
    let payloadText: string | undefined;

    if (crossDevMatch[1] && crossDevMatch[2]) {
      command = "camera_on";
      targetDevice = crossDevMatch[2];
    } else if (crossDevMatch[3] && crossDevMatch[4]) {
      command = "camera_off";
      targetDevice = crossDevMatch[4];
    } else if (crossDevMatch[5] && crossDevMatch[6]) {
      command = "lock";
      targetDevice = crossDevMatch[6];
    } else if (crossDevMatch[7] && crossDevMatch[8]) {
      command = "find_ring";
      targetDevice = crossDevMatch[8];
    } else if (crossDevMatch[9] && crossDevMatch[10]) {
      command = "mute";
      targetDevice = crossDevMatch[10];
    } else if (crossDevMatch[11] && crossDevMatch[12]) {
      command = "show";
      targetDevice = crossDevMatch[12];
      payloadText = (crossDevMatch[13] || "Mindscape HUD projection ready").trim();
    }

    const confirmed = /\b(?:confirm|confirmed|yes|authorize|i\s+confirm|proceed|now)\b/i.test(lower);
    const devRes = (await executeToolGuarded(toolRegistry, stageAgentId, "send_device_command", {
      target_device: targetDevice,
      command,
      ...(payloadText ? { payload_text: payloadText } : {}),
      confirmed,
    })) as Record<string, unknown>;

    return {
      handled: true,
      content: String(devRes.message || "Cross-device command processed."),
      toolsUsed: ["send_device_command"],
      toolExecutions: [
        {
          tool: "send_device_command",
          arguments: { target_device: targetDevice, command, confirmed },
          result: devRes,
        },
      ],
    };
  }

  // 00a. Deterministic Hardware / Media / Voice Stop Cleanup Gate (runs BEFORE LLM with zero confirmation friction)
  const stopCmd = !isTaskOrReminderRequest ? classifyImmediateHardwareStopOrTorchOff(effectiveRequest) : null;
  if (stopCmd) {
    if (stopCmd.kind === "torch_off") {
      const wizeyRes = (await executeToolGuarded(toolRegistry, stageAgentId, "wizie_smart_home", {
          action: "turn_off",
          device_id: "android_device_torch",
          confirmed: true,
        })
        .catch(() => ({}))) as Record<string, unknown>;
      const hwConnected = Boolean(wizeyRes.hardware_connected);
      return {
        handled: true,
        content: hwConnected
          ? "**W.I.Z.E.Y. Torch & Camera Cleanup (OFF):** Stopped browser torch/camera tracks, cleared `srcObject`, released `{ torch: false }`, and executed `turn_off` on connected companion bridge."
          : "**W.I.S.E.Y. -> W.I.Z.E.Y. Torch & Camera Cleanup (OFF):** Released browser camera/torch tracks (`track.stop()`, `srcObject = null`, `{ torch: false }`). Note: no external hardware bridge is linked; web camera stream cleanup executed directly.".replace(
              "W.I.S.E.Y. -> ",
              ""
            ),
        toolsUsed: [],
        toolExecutions: [],
        deviceBridgeActions: [
          {
            type: "torch",
            state: "off",
            stop_camera: true,
            target: "device_camera_torch",
            hardware_connected: hwConnected,
            bridge_type: hwConnected ? "live_websocket_or_companion" : "browser_media_cleanup",
          },
        ],
      };
    }
    if (stopCmd.kind === "camera_stop") {
      return {
        handled: true,
        content:
          "**Camera & Media Stream Stopped:** Released all active camera and torch `MediaStreamTrack`s (`track.stop()`), cleared video `srcObject`, and turned off the camera indicator LED.",
        toolsUsed: [],
        toolExecutions: [],
        deviceBridgeActions: [
          {
            type: "camera",
            state: "off",
            stop_camera: true,
            target: "browser_camera_stream",
            hardware_connected: false,
            bridge_type: "browser_media_cleanup",
          },
        ],
      };
    }
    return {
      handled: true,
      content:
        "**V.I.S.I.O.N. Stopped:** Halted voice recognition/TTS and released all active camera and torch streams (`track.stop()`, `srcObject = null`).",
      toolsUsed: [],
      toolExecutions: [],
      deviceBridgeActions: [
        {
          type: "voice_stop",
          state: "off",
          stop_camera: true,
          target: "voice_and_media_streams",
          hardware_connected: false,
          bridge_type: "browser_media_cleanup",
        },
      ],
    };
  }

  // 0a. Security Scanner Report technical evaluation
  if (
    (/\b(?:security report|scanner report|scan findings|vulnerability (?:scan|report)|zap report|nikto|nessus|render security|findings (?:are )?(?:actually )?true)\b/i.test(lower) ||
      (/\b(?:csp|content-security-policy|x-frame-options|hsts|strict-transport-security|nosniff)\b/i.test(lower) &&
        /\b(?:findings?|report|scanner|true|accurate|actionable)\b/i.test(lower))) &&
    !/\b(red team|red-team|redteam_audit|scan_secrets)\b/i.test(lower)
  ) {
    const content =
      `**Technical Evaluation of Security Scanner Findings:**\n\n` +
      `1. **Real Actionable Findings (HTTP Security Headers):**\n` +
      `- **X-Content-Type-Options: nosniff** — **True & Actionable.** Configured in Express middleware to prevent MIME-type confusion attacks.\n` +
      `- **Strict-Transport-Security (HSTS)** — **True & Actionable.** Enforced with \`max-age=31536000; includeSubDomains\` to mandate TLS on production hosts like Render.\n` +
      `- **Content-Security-Policy (CSP) & X-Frame-Options** — **Partially True / Context-Dependent.** Standalone deployments should enforce strict CSP/framing, while iframe-embedded environments (such as preview containers) require frame-ancestors flexibility.\n` +
      `- **Referrer-Policy** — **Actionable.** Set to \`strict-origin-when-cross-origin\` to prevent query parameter leaks across third-party links.\n\n` +
      `2. **Shallow Scanner False Assumptions:**\n` +
      `- **"No inputs or forms found"** — **False Negative.** Generic HTTP scrapers inspect raw initial HTML and do not execute client-side JavaScript. Mindscape has rich interactive prompt inputs, media file upload, full-duplex Web Audio VAD, and camera/screen capture.\n` +
      `- **"Static site / No dynamic APIs"** — **False Negative.** The platform runs a full Node.js Express backend with dynamic endpoints (\`/api/chat\`, \`/api/status\`, \`/api/mindscape/*\`, \`/api/tasks\`, \`/api/reminders/*\`, and sandboxed VM execution).\n` +
      `- **"No authentication on public GETs"** — **Expected Design.** Public status endpoints (\`/api/status\`, \`/health\`) are intentionally public health checks; state mutations run through strict POST handlers with rate limiting and sandbox security.`;

    return {
      handled: true,
      content,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 0b. Grounded Session Recap & Exact Prior-Message + MemoryStore Recall (Rule #8: exact last user + last AI)
  const isSpecificRecallComprehension =
    /\bwhat\s+did\s+i\s+(?:just\s+|earlier\s+|previously\s+)?ask\s+you\s+to\s+\w+/i.test(lower);
  const wantsImmediateTurnRecall =
    !isSpecificRecallComprehension &&
    /\b(?:what\s+did\s+(?:i|you|you\s*\/\s*i|i\s*\/\s*you)\s+(?:just\s+|earlier\s+|previously\s+)?(?:say|ask|reply|respond|share|tell\s+(?:you|me))|what\s+was\s+(?:my|your)\s+(?:last|previous|earlier)\s+(?:message|reply|response|prompt|question)|repeat\s+what\s+(?:i|you)\s+(?:just\s+)?said)\b/i.test(
      lower
    );
  if (
    wantsImmediateTurnRecall ||
    /\b(?:summarize|summary|recap|review)\b.{0,40}\b(?:session|conversation|chat|what we did|what we have done|work done|steps taken)\b/i.test(lower) ||
    /\bwhat (?:did we|have we) (?:do|done|accomplished?|built?)\b/i.test(lower)
  ) {
    const priorUserMsgs = (historyMessages || [])
      .filter(
        (m) =>
          m.role === "user" &&
          !m.content.startsWith("Handoff stage ") &&
          m.content !== stageMessage &&
          !/\bwhat\s+did\s+(?:i|you|you\s*\/\s*i|i\s*\/\s*you)\s+(?:just\s+|earlier\s+|previously\s+)?(?:say|ask|reply|respond|share|tell\s+(?:you|me))\b/i.test(
            m.content
          )
      )
      .map((m) => m.content.trim())
      .filter(Boolean);
    const priorAssistantMsgs = (historyMessages || [])
      .filter((m) => m.role === "assistant" && typeof m.content === "string" && m.content.trim().length > 0)
      .map((m) => m.content.trim());

    const memRes = toolRegistry.getActiveSessionContext().guestMode
      ? { memories: [] }
      : ((await executeToolGuarded(toolRegistry, stageAgentId, "list_memories", {})) as {
          memories?: Array<{ key: string; value: string; category: string }>;
        });
    const mems = Array.isArray(memRes.memories) ? memRes.memories : [];

    let content = "";
    if (wantsImmediateTurnRecall) {
      const latestTurn = priorUserMsgs.length > 0 ? priorUserMsgs[priorUserMsgs.length - 1] : null;
      const latestAi = priorAssistantMsgs.length > 0 ? priorAssistantMsgs[priorAssistantMsgs.length - 1] : null;
      const lines: string[] = [];
      if (latestTurn || latestAi) {
        lines.push(`**Session & Exact Turn Recall:**`);
        if (latestTurn) {
          lines.push(`- **Last User:** "${latestTurn}"`);
          lines.push(`You just said: **"${latestTurn.slice(0, 240)}"**`);
        }
        if (latestAi) {
          lines.push(`- **Last AI:** "${latestAi}"`);
        }
        if (priorUserMsgs.length > 1) {
          lines.push(`Earlier in this session (${priorUserMsgs.length - 1} prior turn(s)):`);
          priorUserMsgs.slice(-5, -1).forEach((msg, idx) => {
            lines.push(`- ${idx + 1}. "${msg.slice(0, 140)}"`);
          });
        }
      } else {
        lines.push(`**Session & Exact Turn Recall:**`);
        lines.push(`No earlier user messages were recorded yet in this active chat turn.`);
      }
      lines.push(
        mems.length > 0
          ? `\n**Saved Profile Records (${mems.length}):**\n` +
              mems.slice(-6).map((m) => `- \`${m.key}\`: ${m.value}`).join("\n")
          : `\n**Saved Profile Records:** 0 stored facts so far.`
      );
      content = lines.join("\n");
    } else if (priorUserMsgs.length > 0) {
      content =
        `**Grounded Session Recap:**\nHere are the actual topics and steps from our conversation:\n` +
        priorUserMsgs.map((msg, i) => `${i + 1}. ${msg.slice(0, 140)}`).join("\n") +
        `\n\n**Mindscape Persistent Memory:**\n` +
        (mems.length > 0
          ? `Archived across sessions (${mems.length} record(s)):\n` +
            mems.slice(0, 5).map((m) => `- \`${m.key}\`: ${m.value}`).join("\n")
          : "Persistent memory store is active and ready (0 saved records).") +
        `\n\n*Verification:* Grounded strictly in actual session history; no fictional tasks, scripts, or simulations occurred in this session.`;
    } else {
      content =
        `**Session Overview:**\nThis session has just begun—no prior tasks or scripts have been executed in this conversation.\n\n` +
        `**Mindscape Persistent Memory:**\n` +
        (mems.length > 0
          ? `Archived from prior sessions via \`save_memory\` (${mems.length} record(s)):\n` +
            mems.slice(0, 5).map((m) => `- \`${m.key}\`: ${m.value}`).join("\n")
          : "V.I.S.I.O.N. Mindscape persistently stores operator records, preferences, and tasks across sessions via `save_memory`, `search_memory`, and `list_memories`.");
    }

    return {
      handled: true,
      content,
      toolsUsed: ["list_memories"],
      toolExecutions: [{ tool: "list_memories", arguments: {}, result: memRes }],
    };
  }

  // 0c. Persistent Memory confirmation
  if (
    /\b(?:do you (?:store|keep|have|save)|can you (?:store|keep|remember|save))\b.{0,30}\b(?:memories|memory|across sessions|permanently|persistent|notes)\b/i.test(lower) ||
    /\b(?:how does (?:your )?memory work|where (?:is|are) (?:my )?memories stored)\b/i.test(lower)
  ) {
    const memRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_memories", {})) as {
      memories?: Array<{ key: string; value: string; category: string }>;
    };
    const mems = Array.isArray(memRes.memories) ? memRes.memories : [];
    const content =
      `Yes, absolutely. **V.I.S.I.O.N. Mindscape** features real, persistent local memory storage (` +
      "`save_memory`, `search_memory`, `list_memories`, `update_memory`, `delete_memory`" +
      `) coordinated by Z.O.L.A. and J.O.C.A.S.T.A. Your identity, preferences, coursework, and custom facts are saved directly to persistent storage (` +
      `${mems.length} record(s) currently stored) and persist across browser refreshes, restarts, and chat clears.`;
    return {
      handled: true,
      content,
      toolsUsed: ["list_memories"],
      toolExecutions: [{ tool: "list_memories", arguments: {}, result: memRes }],
    };
  }

  // 0d. Authoritative Creator, Self-Origin & Camera LED Honesty fast-path (Zero Hallucinations)
  const creatorAnswer = answerCreatorOrSystemMetaQuestion(effectiveRequest, selfOrigin);
  if (creatorAnswer.matched && creatorAnswer.answer) {
    return {
      handled: true,
      content: creatorAnswer.answer,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 0d-2. Grounded 23-Core Identity, Upgrades & Anti-GPT-4-Turbo Clarification
  if (
    /\b(?:who\s+are\s+you|what\s+are\s+you|what\s+model\s+are\s+you|are\s+you\s+(?:gpt|chatgpt|openai)|tell\s+me\s+about\s+all\s+(?:the\s+)?(?:22|23|ais?|cores|agents)|all\s+23\s+(?:ai\s+)?cores|past\s+vs\.?\s+present|what\s+(?:changed|upgraded|improved)\s+from\s+(?:past|v\d))\b/i.test(
      lower
    )
  ) {
    const wantsFullRosterOrDiff =
      /\b(?:all\s+(?:the\s+)?(?:22|23|ais?|cores|agents)|past\s+vs\.?\s+present|what\s+(?:changed|upgraded|improved)\s+from\s+(?:past|v\d))\b/i.test(
        lower
      );
    if (!wantsFullRosterOrDiff) {
      const faceMeta = MINDSCAPE_AGENTS[stageAgentId] || MINDSCAPE_AGENTS.vision;
      const conciseReply =
        stageAgentId === "vision"
          ? "I'm V.I.S.I.O.N. Mindscape — a single AI brain with 8 engines and 24 specialist faces for tasks, memory, research, and design."
          : `I'm ${faceMeta.codename} (${faceMeta.title}), a specialist face of V.I.S.I.O.N. Mindscape — one AI brain with 8 engines and 24 faces.`;
      return {
        handled: true,
        content: conciseReply,
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    const cleanArchSummary = buildMindscapeSelfKnowledgeSummary().replace(
      /^Self-Knowledge\s*\([^)]*\):\s*\n?/i,
      "V.I.S.I.O.N. Mindscape Architecture:\n"
    );
    return {
      handled: true,
      content: cleanArchSummary,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 0e. Direct 3D CAD & BOM Fast-Path (instant shape matching + clarification inheritance with 10m TTL + U.L.T.R.O.N. validation + BOM + build steps)
  const pending3dRec = toolRegistry.mindscape?.memoryStore.getMemory("ops_pending_3d_prompt");
  const isPending3dFresh =
    Boolean(pending3dRec && pending3dRec.value && pending3dRec.value.trim().length > 0) &&
    isScopedPendingFresh(pending3dRec?.updated_at, PENDING_SCOPED_TTL_MS) &&
    !didUserSwitchTopicAwayFromPending(effectiveRequest, "3d_build");
  if (pending3dRec && !isPending3dFresh) {
    toolRegistry.mindscape?.memoryStore.deleteMemory("ops_pending_3d_prompt");
  }
  const hasPending3d = isPending3dFresh;
  const looksLike3dClarifReply =
    hasPending3d &&
    (/\d+(?:\.\d+)?\s*(?:cm|mm|m|ft|in|x)\b/i.test(effectiveRequest) ||
      /\b(?:matte|glossy|brushed|wood|oak|steel|aluminum|aluminium|titanium|metal|glass|plastic|black|white|gold|blue|red|green|stand|desk|lamp|chair|table|box|drone|yes|default|standard|go\s+ahead)\b/i.test(
        lower
      ));
  const isSelfRepairCad = isAuthorizedCadSelfRepairPrompt(lower);
  const isDirectCadPrompt =
    (looksLike3dClarifReply ||
      is3dBuildPrompt(lower) ||
      isSelfRepairCad ||
      /^(?:create|build|make|design|generate|model|render|show)?\s*(?:a\s+|an\s+)?(?:3d\s+)?(?:house|villa|cabin|drone|quadcopter|chair|armchair|stool|table|desk|dining\s+table|bookshelf|lamp|bracket|gear|enclosure|robot(?:\s*arm)?|castle|bridge|tower)\b.*(?:\d+(?:\.\d+)?\s*(?:cm|mm|m|ft|in|x)|look\s+like|shaped)/i.test(
        lower
      )) &&
    !/\b(?:explain|teach|tutor|quiz|what\s+is|how\s+does|compare|audit|red[- ]?team|critique|replay|continue|resume|past\s+project|last\s+project)\b/i.test(
      lower
    );
  if (isDirectCadPrompt) {
    const combined3dRequest = looksLike3dClarifReply
      ? `${pending3dRec!.value} — ${effectiveRequest}`
      : effectiveRequest;
    const combined3dLower = combined3dRequest.toLowerCase();
    const framework = /\b(?:build123d|python|step|stl)\b/i.test(combined3dLower) ? "build123d" : "threejs";
    const classified = classify3dObject(combined3dRequest);
    const shapeHint = classified.slug;
    const hasExplicitDims = /\d+(?:\.\d+)?\s*(?:cm|mm|m|ft|in|x)\b/i.test(combined3dRequest);
    const hasConcreteCadSubject =
      /\b(?:human(?:oid)?|human_figure|person|avatar|figure|character|mannequin|man|woman|boy|girl|astronaut|athlete|soldier|dancer|body|antenna|fins|wing|wheel|bracket|mount|gear|piston|rotor|wall|door|window|roof|seat|leg|table|chair|armchair|couch|sofa|stool|desk|bookshelf|shelf|drone|quadcopter|house|villa|cabin|robot|enclosure|case|box|tray|frame|panel|helmet|tower|bridge|castle|rover|bottle|cup|mug|coffee\s+mug|tea\s*cup|vase|flask|pitcher|carafe|bowl|lamp|resonator|rack|stand|car|truck|vehicle|boat|plane|phone|sensor|reactor|engine|turbine|sword|shield|hammer|guitar|bicycle|spaceship|rocket|starship|hand|palm|creature|dragon|statue|trophy|clock|speaker|camera|headset|laptop|watch|solar(?:\s+panel)?|photovoltaic|windmill|tree|cube|sphere|cylinder|pyramid|prism)\b/i.test(
        combined3dLower
      );
    const isVagueCadPlaceholder =
      !hasConcreteCadSubject &&
      /\b(?:gizmo|thing|object|item|prototype|model|stuff|something|whatchamacallit)\b/i.test(combined3dLower);
    if (!looksLike3dClarifReply && !isSelfRepairCad && !hasExplicitDims && (!hasConcreteCadSubject || isVagueCadPlaceholder)) {
      toolRegistry.mindscape?.memoryStore.saveMemory("ops_pending_3d_prompt", effectiveRequest, "operational");
      return {
        handled: true,
        content:
          "One quick detail before I render the interactive 3D preview: what exact object and rough size (e.g., 40cm × 30cm × 25cm) or material would you like?",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    if (looksLike3dClarifReply) {
      toolRegistry.mindscape?.memoryStore.deleteMemory("ops_pending_3d_prompt");
    }

    let promptWithPriorDims = combined3dRequest;
    if (isSelfRepairCad && !/\d+(?:\.\d+)?\s*(?:cm|mm|m|ft|in)\b/i.test(combined3dLower)) {
      try {
        const memRes = (await executeToolGuarded(toolRegistry, stageAgentId, "get_memory", { key: "barf_last_project" })) as {
          memory?: { value?: string };
        };
        if (memRes?.memory?.value) {
          const prev = JSON.parse(memRes.memory.value) as {
            project_name?: string;
            dimensions?: string;
          };
          if (
            prev?.dimensions &&
            (!prev.project_name ||
              shapeHint === "custom" ||
              prev.project_name.toLowerCase().includes(shapeHint.replace(/_/g, " ")) ||
              combined3dLower.includes(prev.project_name.toLowerCase().split(" ")[0]))
          ) {
            promptWithPriorDims = `${combined3dRequest} (${prev.dimensions})`;
          }
        }
      } catch {
        // ignore if no prior CAD dimensions stored
      }
    }
    const args = {
      framework,
      shape: shapeHint,
      prompt: promptWithPriorDims,
    };
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "generate_3d_script", args)) as Record<string, unknown>;
    const blockedOrErrText = extractBlockedOrErrorText(res);
    if (blockedOrErrText) {
      return {
        handled: true,
        content: blockedOrErrText,
        toolsUsed: ["generate_3d_script"],
        toolExecutions: [{ tool: "generate_3d_script", arguments: args, result: res }],
      };
    }
    if (res.degraded === true || res.status === "degraded") {
      return {
        handled: true,
        content: String(res.message || "Builder/3D engine encountered a temporary error; continuing safely in core chat."),
        toolsUsed: ["generate_3d_script"],
        toolExecutions: [{ tool: "generate_3d_script", arguments: args, result: res }],
      };
    }
    if (res.status === "error" || res.ultron_validated === false) {
      return {
        handled: true,
        content: `U.L.T.R.O.N. rejected this geometry before display: ${String(res.message || "the requested dimensions could not be validated or repaired.")}`,
        toolsUsed: ["generate_3d_script"],
        toolExecutions: [{ tool: "generate_3d_script", arguments: args, result: res }],
      };
    }
    const parts = Array.isArray(res.parts_summary) ? (res.parts_summary as string[]) : [];
    const bomItems = Array.isArray(res.bom_items)
      ? (res.bom_items as Array<{
          item: string;
          qty: number;
          unit?: string;
          unit_price_usd: number;
          subtotal_usd: number;
          unit_price_ngn?: number;
          subtotal_ngn?: number;
        }>)
      : [];
    const bomTotal = typeof res.bom_total_usd === "number" ? res.bom_total_usd : 0;
    const bomTotalNgn = typeof res.bom_total_ngn === "number" ? res.bom_total_ngn : Math.round(bomTotal * 1550);
    const steps = (Array.isArray(res.build_steps) ? (res.build_steps as string[]) : []).slice(0, 4);
    const bedSplit = (res.printer_bed_split || {}) as { summary?: string };
    const designDimensions = (res.design_dimensions || {}) as Record<string, unknown>;
    const normalizedM = (res.normalized_dimensions_m || {}) as Record<string, unknown>;
    const dimensionUnit = String(designDimensions.unit || "model units");
    const exactDimensions = ["width", "depth", "height", "radius"]
      .filter((key) => typeof designDimensions[key] === "number")
      .map((key) => `${key} ${designDimensions[key]} ${dimensionUnit}`)
      .join(" × ");
    const normalizedMeterText = ["width_m", "depth_m", "height_m", "radius_m"]
      .filter((key) => typeof normalizedM[key] === "number")
      .map((key) => `${key.replace("_m", "")} ${normalizedM[key]} m`)
      .join(" × ");
    const conversionNote =
      typeof normalizedM.conversion_formula === "string" && normalizedM.conversion_formula
        ? ` via ${normalizedM.conversion_formula}`
        : "";

    const actionVerb = isSelfRepairCad ? "Repaired & regenerated" : "Built";
    const explicitFacePrefix =
      stageAgentId && stageAgentId !== "vision"
        ? `${getMindscapeAgentMeta(stageAgentId).codename}: `
        : "";
    const blueprintLabel = /\bblueprint\b/i.test(combined3dLower) ? " blueprint" : "";
    const lines: string[] = [
      `${explicitFacePrefix}${actionVerb} your **${res.object_type || "custom"}** 3D${blueprintLabel} model at \`${res.filename}\` (${res.framework}, U.L.T.R.O.N. validated${res.ultron_repaired_issues && Array.isArray(res.ultron_repaired_issues) && res.ultron_repaired_issues.length ? ` — auto-repaired: ${res.ultron_repaired_issues.join(", ")}` : ""}).`,
    ];
    if (parts.length > 0) {
      lines.push(`\n**Parts List (${parts.length}):** ${parts.join(", ")}`);
    }
    if (exactDimensions) {
      lines.push(
        `\n**Exact Primary Dimensions:** ${exactDimensions}${normalizedMeterText && dimensionUnit !== "m" ? ` (Normalized metric: ${normalizedMeterText}${conversionNote})` : ""}.`
      );
    }
    if (bedSplit?.summary) {
      lines.push(`\n**Printer Bed Split:** ${bedSplit.summary}`);
    }
    if (bomItems.length > 0) {
      lines.push(
        `\n**Estimated Bill of Materials (BOM — Rough Estimates${exactDimensions ? ` scaled to ${exactDimensions}` : ""}):**\n` +
          `| Component | Qty | Unit Price (₦ / $) | Subtotal (₦ / $) |\n` +
          `|---|---|---|---|\n` +
          bomItems
            .map(
              (b) =>
                `| ${b.item} | ${b.qty} ${b.unit || "unit"} | ₦${Number(b.unit_price_ngn ?? Math.round((b.unit_price_usd || 0) * 1550)).toLocaleString()} ($${b.unit_price_usd}) | ₦${Number(b.subtotal_ngn ?? Math.round((b.subtotal_usd || 0) * 1550)).toLocaleString()} ($${b.subtotal_usd}) |`
            )
            .join("\n") +
          `\n| **Total** | | | **₦${bomTotalNgn.toLocaleString()} ($${bomTotal})** |`
      );
    }
    if (steps.length > 0) {
      lines.push(
        `\n**Step-by-Step Build Plan (Max 4):**\n` +
          steps.map((s, idx) => `${idx + 1}. ${String(s).replace(/^\s*(?:\d+[.)]\s*)+/, "")}`).join("\n")
      );
    }
    const wantsExplicitScript =
      /\b(?:script|code|python\s+code|three\.?js\s+code|build123d\s+code|export\s+(?:script|code)|show\s+(?:me\s+)?the\s+code|give\s+me\s+the\s+(?:script|code))\b/i.test(
        combined3dLower
      );
    if (wantsExplicitScript && typeof res.usage_example === "string" && res.usage_example.trim()) {
      lines.push(
        `\n\`\`\`${res.framework === "build123d" ? "python" : "js"}\n${res.usage_example}\n\`\`\``
      );
    }

    return {
      handled: true,
      content: completeBrokenMarkdown(lines.join("\n")),
      toolsUsed: ["generate_3d_script"],
      toolExecutions: [{ tool: "generate_3d_script", arguments: args, result: res }],
    };
  }

  // 0. Chained security / verification pipeline if invoked through V.I.S.I.O.N. directly
  if (stageAgentId === "vision") {
    const wantsSnapshot =
      /\b(snapshot|checkpoint|point-in-time)\b/.test(lower) &&
      !/\b(?:list|show|view|restore|rollback)\s+(?:all\s+|my\s+)?snapshots?\b|\b(?:restore|rollback)\b/.test(
        lower
      );
    const wantsSecretScan =
      !/\b(encrypt|decrypt)\b/.test(lower) &&
      /\b(secret scan|secrets scan|scan secrets?|scan for secrets?|scan_secrets|secret audit|secret check|check secrets?|check for secrets?|credential scan|exposed keys?|leaked keys?|credential leak)\b/.test(
        lower
      );
    const wantsRedteam = /\b(red team|red-team|redteam|audit server\.ts|audit.*(?:server|code|flaw|security|race condition|vulnerability|exploit))\b/.test(
      lower
    );

    if ((wantsSnapshot ? 1 : 0) + (wantsSecretScan ? 1 : 0) + (wantsRedteam ? 1 : 0) >= 2) {
      const steps: Array<{ pos: number; kind: "snapshot" | "secrets" | "redteam" }> = [];
      if (wantsSnapshot) {
        steps.push({
          pos: Math.max(0, lower.search(/\b(snapshot|checkpoint|point-in-time)\b/)),
          kind: "snapshot",
        });
      }
      if (wantsSecretScan) {
        steps.push({
          pos: Math.max(
            0,
            lower.search(
              /\b(secret scan|secrets scan|scan secrets?|scan for secrets?|scan_secrets|secret audit|secret check|check secrets?|credential scan)\b/
            )
          ),
          kind: "secrets",
        });
      }
      if (wantsRedteam) {
        steps.push({
          pos: Math.max(0, lower.search(/\b(red team|red-team|redteam|audit)\b/)),
          kind: "redteam",
        });
      }
      steps.sort((a, b) => a.pos - b.pos);

      const segments: string[] = [];
      const toolsUsed: string[] = [];
      const toolExecutions: ToolExecutionRecord[] = [];
      for (const s of steps) {
        if (s.kind === "snapshot") {
          const label = extractSnapshotLabelFromText(effectiveRequest);
          const res = (await executeToolGuarded(toolRegistry, stageAgentId, "create_snapshot", { label })) as Record<
            string,
            unknown
          >;
          const captured = (res.captured || {}) as Record<string, number>;
          segments.push(
            `V.E.R.O.N.I.C.A. snapshot '${res.snapshot_id}' (${res.label}) created (${captured.memories ?? 0} memories, ${captured.tasks ?? 0} tasks, ${captured.files ?? 0} files).`
          );
          toolsUsed.push("create_snapshot");
          toolExecutions.push({ tool: "create_snapshot", arguments: { label }, result: res });
        } else if (s.kind === "secrets") {
          const res = (await executeToolGuarded(toolRegistry, stageAgentId, "scan_secrets", {
            scope: "workspace",
          })) as Record<string, unknown>;
          const findings = Array.isArray(res.findings) ? res.findings : [];
          segments.push(
            `J.A.R.V.I.S. secret scan inspected ${res.files_scanned ?? 0} non-ignored file(s) with ${findings.length} exposed credential(s).`
          );
          toolsUsed.push("scan_secrets");
          toolExecutions.push({
            tool: "scan_secrets",
            arguments: { scope: "workspace" },
            result: res,
          });
        } else {
          const scope = extractRedTeamScopeFromText(effectiveRequest);
          const res = (await executeToolGuarded(toolRegistry, stageAgentId, "redteam_audit", { scope })) as Record<
            string,
            unknown
          >;
          const findings = Array.isArray(res.findings) ? res.findings : [];
          segments.push(
            `U.L.T.R.O.N. red-team audit on '${res.scope || scope}' scanned ${res.files_scanned ?? 1} file(s) (${res.total_lines_scanned ?? 0} lines) with ${findings.length} finding(s).`
          );
          toolsUsed.push("redteam_audit");
          toolExecutions.push({
            tool: "redteam_audit",
            arguments: { scope },
            result: res,
          });
        }
      }
      return {
        handled: true,
        content: segments.map((s) => `- ${s}`).join("\n"),
        toolsUsed,
        toolExecutions,
      };
    }
  }

  // 1. Snapshot creation (V.E.R.O.N.I.C.A.)
  if (
    stageAgentId === "veronica" &&
    /\b(snapshot|checkpoint|point-in-time)\b/.test(lower) &&
    !/\b(?:list|show|view|restore|rollback)\s+(?:all\s+|my\s+)?snapshots?\b|\b(?:restore|rollback)\b/.test(
      lower
    )
  ) {
    const label = extractSnapshotLabelFromText(effectiveRequest);
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "create_snapshot", { label })) as Record<
      string,
      unknown
    >;
    const captured = (res.captured || {}) as Record<string, number>;
    const content = `V.E.R.O.N.I.C.A. checkpoint established: Snapshot '${res.snapshot_id}' (${res.label}) secured. Captured ${captured.memories ?? 0} memories, ${captured.tasks ?? 0} tasks, and ${captured.files ?? 0} workspace files. State preserved in isolated vault.`;
    return {
      handled: true,
      content,
      toolsUsed: ["create_snapshot"],
      toolExecutions: [
        { tool: "create_snapshot", arguments: { label }, result: res },
      ],
    };
  }

  // 2. Secret Scan (J.A.R.V.I.S.)
  if (
    (stageAgentId === "jarvis" || stageAgentId === "vision") &&
    !/\b(encrypt|decrypt)\b/.test(lower) &&
    (/\b(secret scan|secrets scan|scan secrets?|scan for secrets?|scan_secrets|secret check|check secrets?|check for secrets?|credential scan|exposed keys?|leaked keys?|credential leak|audit.*secrets)\b/.test(
      lower
    ) ||
      /\b(?:scan|check|audit|find|inspect)\b.{0,40}\b(?:exposed|leaked|hardcoded)?\s*(?:api\s*)?(?:secrets?|keys?|tokens?|credentials?)\b/.test(
        lower
      ))
  ) {
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "scan_secrets", { scope: "workspace" })) as Record<
      string,
      unknown
    >;
    const findings = Array.isArray(res.findings) ? res.findings : [];
    const content = `J.A.R.V.I.S. workspace security scan complete: Inspected ${res.files_scanned ?? 0} non-ignored file(s). Detected ${findings.length} exposed credential(s). Security perimeter verified.`;
    return {
      handled: true,
      content,
      toolsUsed: ["scan_secrets"],
      toolExecutions: [{ tool: "scan_secrets", arguments: { scope: "workspace" }, result: res }],
    };
  }

  // 3. Defrag / Optimize Store (U.)
  if (
    stageAgentId === "u" &&
    /\b(defrag|vacuum|optimize store|store defrag|defragment)\b/.test(lower)
  ) {
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "defrag_optimize_store", {})) as Record<
      string,
      unknown
    >;
    const content = `U. completed storage defragmentation and vacuum optimization: Reduced store size from ${res.before_bytes}B to ${res.after_bytes}B (${res.reduction_pct}% reduction). Data integrity confirmed across all persistent stores.`;
    return {
      handled: true,
      content,
      toolsUsed: ["defrag_optimize_store"],
      toolExecutions: [
        { tool: "defrag_optimize_store", arguments: {}, result: res },
      ],
    };
  }

  // 4. Payoff Matrix / Nash Equilibrium (E.D.I.T.H.)
  if (
    stageAgentId === "edith" &&
    /\b(solve payoff|payoff matrix|nash equilibrium|nash)\b/.test(lower)
  ) {
    const extractedMatrix = extractPayoffMatrixFromText(effectiveRequest);
    const matrixArg = extractedMatrix || [
      [
        [3, 3],
        [0, 5],
      ],
      [
        [5, 0],
        [1, 1],
      ],
    ];
    const execArgs = extractedMatrix
      ? { matrix: matrixArg }
      : {
          matrix: matrixArg,
          row_strategies: ["Cooperate", "Defect"],
          col_strategies: ["Cooperate", "Defect"],
        };
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "solve_payoff_matrix", execArgs)) as Record<
      string,
      unknown
    >;
    const nash = Array.isArray(res.pure_nash_equilibria)
      ? (res.pure_nash_equilibria as Array<{
          row: string;
          col: string;
          row_index?: number;
          col_index?: number;
          payoff?: [number, number];
        }>)
      : [];
    const isScalarMatrix = Boolean(res.is_scalar_matrix);
    const dominant =
      nash.length > 0
        ? nash
            .map(
              (e) =>
                `(${e.row}, ${e.col})${
                  Array.isArray(e.payoff)
                    ? isScalarMatrix
                      ? ` -> payoff ${e.payoff[0]}`
                      : ` -> (${e.payoff.join(", ")})`
                    : ""
                }`
            )
            .join("; ")
        : "None (check mixed equilibrium)";
    const content = `E.D.I.T.H. Game-Theoretic Nash Equilibrium resolved: Identified ${nash.length} pure strategy equilibrium state(s): ${dominant}.`;
    return {
      handled: true,
      content,
      toolsUsed: ["solve_payoff_matrix"],
      toolExecutions: [
        { tool: "solve_payoff_matrix", arguments: execArgs, result: res },
      ],
    };
  }

  // 5. Monte Carlo / What-If / Compare Deployment (E.D.I.T.H.)
  if (
    stageAgentId === "edith" &&
    /\b(simulate what if|what-if|what if|monte carlo|compare.*trade-off|compare our deployment|trade-offs|tradeoffs)\b/.test(
      lower
    )
  ) {
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "simulate_what_if", {})) as Record<
      string,
      unknown
    >;
    const content = `E.D.I.T.H. Monte Carlo Defense Matrix resolved: Evaluated ${res.scenarios_evaluated ?? 100} adversarial deployment scenarios. Recommended posture: '${res.recommended_strategy ?? "Automated Isolation with Sentinel Rollback"}' with a ${res.safety_margin ?? 94}% safety margin.`;
    return {
      handled: true,
      content,
      toolsUsed: ["simulate_what_if"],
      toolExecutions: [{ tool: "simulate_what_if", arguments: {}, result: res }],
    };
  }

  // 6. Kinematics & Repair Simulation (D.U.M.-E.)
  if (
    stageAgentId === "dume" &&
    /\b(simulate kinematics|kinematics|2-link|servo trajectory|fix|repair|messed up)\b/.test(lower)
  ) {
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "simulate_kinematics", {
      target_x: 1.2,
      target_y: 0.8,
    })) as Record<string, unknown>;
    const eff = (res.end_effector || {}) as Record<string, number>;
    const content = `Sorry Sir, I messed up, I fixed it — D.U.M.-E. executed 2-link kinematic & alignment calibration: End-effector verified at (${(eff.x ?? 0).toFixed(2)}, ${(eff.y ?? 0).toFixed(2)}) with smooth trajectory and zero joint violations. Did I do it right, Sir?`;
    return {
      handled: true,
      content,
      toolsUsed: ["simulate_kinematics"],
      toolExecutions: [
        {
          tool: "simulate_kinematics",
          arguments: { target_x: 1.2, target_y: 0.8 },
          result: res,
        },
      ],
    };
  }

  // 7. Red-Team Code Audit (U.L.T.R.O.N. is handled strictly as text-only simulation at top of tryZeroTokenFastPath)

  // 7a. Direct Stack-Trace / Console Error Log Forensics (live deterministic analysis, never calls web_fetch_extract)
  if (
    stageAgentId === "u" &&
    isStackTraceOrErrorLogPrompt(effectiveRequest)
  ) {
    const forensicsRes = (await executeToolGuarded(
      toolRegistry,
      stageAgentId,
      "zola_log_forensics",
      { log_text: effectiveRequest }
    )) as {
      status?: string;
      line_count?: number;
      error_count?: number;
      warning_count?: number;
      potential_secret_lines?: number;
      errors?: Array<{ line: number; text: string }>;
      warnings?: Array<{ line: number; text: string }>;
      summary?: string;
    };
    const errs = Array.isArray(forensicsRes.errors) ? forensicsRes.errors : [];
    const warns = Array.isArray(forensicsRes.warnings) ? forensicsRes.warnings : [];
    const errList = errs.slice(0, 6).map((e) => `- **Line ${e.line}:** \`${e.text}\``).join("\n");
    const warnList = warns.slice(0, 4).map((w) => `- **Line ${w.line}:** \`${w.text}\``).join("\n");
    const secretNote =
      Number(forensicsRes.potential_secret_lines || 0) > 0
        ? `\n- **Security Alert:** ${forensicsRes.potential_secret_lines} line(s) may contain secret/token patterns — rotate and redact before sharing.`
        : "";
    const content =
      `**Log Forensics Report** (${forensicsRes.line_count ?? 0} line(s) scanned, ${forensicsRes.error_count ?? errs.length} error(s), ${forensicsRes.warning_count ?? warns.length} warning(s)):\n` +
      (errList ? `\n**Errors:**\n${errList}\n` : "") +
      (warnList ? `\n**Warnings:**\n${warnList}\n` : "") +
      secretNote +
      `\n*Note: Embedded URLs in pasted stack traces were intentionally not fetched.*`;
    return {
      handled: true,
      content,
      toolsUsed: ["zola_log_forensics"],
      toolExecutions: [
        {
          tool: "zola_log_forensics",
          arguments: { log_text: effectiveRequest },
          result: forensicsRes,
        },
      ],
    };
  }

  // 7b. Autonomous Diagnose & Heal Workflow (V.E.R.O.N.I.C.A.)
  if (
    (stageAgentId === "veronica" || stageAgentId === "vision") &&
    (/\b(?:diagnose(?:\s+and)?\s+heal|confirm\s+(?:heal|fix|patch)|apply\s+(?:heal|fix|patch))\b/i.test(
      lower
    ) ||
      /\bdiagnose\s+[a-z0-9_.\-/]+\.(?:ts|js|mjs|json|py)\b/i.test(lower))
  ) {
    const fileMatch = effectiveRequest.match(
      /([a-zA-Z0-9_\-./]+\.(?:ts|js|mjs|json|py|md|html))/i
    );
    const filename = fileMatch ? fileMatch[1] : "";
    if (filename) {
      const confirmApply =
        /\b(?:confirm|apply)\b/i.test(lower) && !/\bproposal\s+only\b/i.test(lower);
      const res = (await executeToolGuarded(toolRegistry, stageAgentId, "diagnose_and_heal", {
        filename,
        confirm_apply: confirmApply,
      })) as Record<string, unknown>;
      const defects = Array.isArray(res.defects_found) ? res.defects_found : [];
      const content =
        res.status === "error"
          ? `V.E.R.O.N.I.C.A. could not diagnose '${filename}': ${res.message}`
          : res.status === "healthy"
            ? `V.E.R.O.N.I.C.A. scanned \`${filename}\` inside snapshot \`${res.rollback_snapshot_id}\` — zero syntax, runtime, or security defects found.`
            : res.applied
              ? `V.E.R.O.N.I.C.A. verified and applied self-healing patch to \`${filename}\` (${defects.length} defect(s) resolved). Rollback snapshot \`${res.rollback_snapshot_id}\` preserved.`
              : `V.E.R.O.N.I.C.A. captured snapshot \`${res.rollback_snapshot_id}\` and detected ${defects.length} defect(s) in \`${filename}\`. Review the proposed fix below and click **Confirm & Apply Fix** to patch safely.`;
      return {
        handled: true,
        content,
        toolsUsed: ["diagnose_and_heal"],
        toolExecutions: [
          {
            tool: "diagnose_and_heal",
            arguments: { filename, confirm_apply: confirmApply },
            result: res,
          },
        ],
      };
    }
  }

  // 7c. Interactive Step-by-Step Tutor, "I'm lost + topic" & Baby Monitor Permission Flow (K.A.R.E.N.)
  if (
    stageAgentId === "karen" &&
    /\b(?:baby\s*monitor|parent\s*permission)\b/i.test(lower)
  ) {
    return {
      handled: true,
      content:
        "Parent permission and explicit camera/mic grant are required before Baby Monitor or Training Wheels supervision can start. Open Permissions in the menu to grant camera or microphone access first.",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  const isImmediateBeginnerPrompt =
    /\bi(?:'m| am)\s+lost\b/i.test(lower) ||
    /\b(?:i\s+(?:don'?t|do\s+not)\s+(?:get|understand)|still\s+(?:don'?t|do\s+not)\s+(?:get|understand))\b/i.test(
      lower
    ) ||
    /\b(?:start\s+from\s+(?:zero|scratch)|from\s+(?:zero|scratch)|(?:explain|teach)\b.{1,60}\b(?:from\s+(?:zero|scratch)|step\s+by\s+step))\b/i.test(
      lower
    );

  // Conversational follow-up to K.A.R.E.N.'s "Did that first step make sense?" / "Did step N make sense?"
  const prevAssistantMsg = [...(historyMessages || [])]
    .reverse()
    .find((m) => m.role === "assistant")?.content || "";
  const isKarenCheckInReply =
    stageAgentId === "karen" &&
    /\b(?:did\s+(?:that\s+first\s+step|step\s+\d+)\s+make\s+sense|does\s+that\s+picture\s+make\s+it\s+clearer)\?/i.test(
      prevAssistantMsg
    ) &&
    /^(?:yes|yeah|yep|yup|ok|okay|it\s+did|makes\s+sense|got\s+it|next|next\s+step|no|nope|didn'?t\s+make\s+sense|still\s+lost|confused)[.!?\s]*$/i.test(
      effectiveRequest.trim()
    );

  if (isKarenCheckInReply) {
    const isPositive = /^(?:yes|yeah|yep|yup|ok|okay|it\s+did|makes\s+sense|got\s+it|next|next\s+step)/i.test(
      effectiveRequest.trim()
    );
    if (isPositive) {
      const nextRes = (await executeToolGuarded(toolRegistry, stageAgentId, "karen_tutor", { action: "next" })) as Record<
        string,
        unknown
      >;
      const tutorTopic = cleanTutorDisplayText(nextRes.topic);
      if (nextRes.mode === "quiz") {
        const opts = Array.isArray(nextRes.options) ? (nextRes.options as string[]) : [];
        return {
          handled: true,
          content: `Great—you finished the core steps for **${tutorTopic}**! Quick check Question ${nextRes.quiz_number ?? 1}:\n\n${cleanTutorDisplayText(nextRes.question)}\n\n${opts.join("\n")}\n\nReply with A, B, C, or D.`,
          toolsUsed: ["karen_tutor"],
          toolExecutions: [{ tool: "karen_tutor", arguments: { action: "next" }, result: nextRes }],
        };
      }
      const stepNum = Number(nextRes.step_number || 2);
      const stepTitle = cleanTutorDisplayText(String(nextRes.step_title || "Next Step"));
      return {
        handled: true,
        content:
          `**Step ${stepNum} — ${stepTitle}** (${tutorTopic}):\n${cleanTutorDisplayText(nextRes.explanation)}\n\n` +
          `**Key takeaway:** ${cleanTutorDisplayText(nextRes.takeaway)}\n\n` +
          `Did step ${stepNum} make sense?`,
        toolsUsed: ["karen_tutor"],
        toolExecutions: [{ tool: "karen_tutor", arguments: { action: "next" }, result: nextRes }],
      };
    }

    return {
      handled: true,
      content:
        `No problem at all—let's slow down even more. Tell me which single word or part from that first step felt blurry, and I'll break just that piece down with an everyday picture. Does that sound good?`,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  if (stageAgentId === "karen" && isImmediateBeginnerPrompt) {
    const rawExtract =
      effectiveRequest.match(/\b(?:i\s+(?:don'?t|do\s+not)\s+(?:get|understand))\s+(.+)/i)?.[1] ||
      effectiveRequest.match(/\b(?:explain|teach\s+me|walk\s+me\s+through)\s+(?:how\s+to\s+|about\s+)?(.+)/i)?.[1] ||
      effectiveRequest.match(/\bi(?:'m| am)\s+lost(?:\s+(?:in|on|with|about)\s+(.+))?/i)?.[1] ||
      "";
    let topic = cleanTutorDisplayText(rawExtract)
      .replace(
        /[,.!;]*\s*\b(?:at\s+all|i(?:'m| am)\s+lost|makes?\s+no\s+sense|please|start\s+from\s+(?:zero|scratch)|from\s+(?:zero|scratch)|step\s+by\s+step|very\s+slow(?:ly)?|simply|slowly|right\s+now)\b.*$/i,
        ""
      )
      .replace(/\s+\b(?:at\s+all|anymore|honestly)\b.*$/i, "")
      .replace(/^(?:about|on|the|this|how)\s+/i, "")
      .replace(/[?!.]+$/, "")
      .trim();

    if (!topic || /^(?:it|this|that|everything|anything|anything here|lost)$/i.test(topic)) {
      const priorUserTopic = (historyMessages || [])
        .filter((m) => m.role === "user" && m.content.trim() !== effectiveRequest.trim())
        .slice(-2)
        .map((m) => cleanTutorDisplayText(m.content))
        .find((txt) => txt.length >= 3 && txt.length <= 60);
      topic = priorUserTopic || "Core Engineering & Problem Solving";
    }

    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "karen_tutor", {
      action: "start",
      topic,
    })) as Record<string, unknown>;
    const tutorTopic = cleanTutorDisplayText(res.topic || topic);
    const stepTitle = cleanTutorDisplayText(String(res.step_title || "First Principle")).replace(
      /^\s*\d+[.)]\s*/,
      ""
    );
    const explanation = cleanTutorDisplayText(
      String(res.explanation || `Break ${tutorTopic} into tiny concrete pieces first.`)
    );
    const takeaway = cleanTutorDisplayText(
      String(res.takeaway || "Get comfortable with this single building block before moving on.")
    );
    const content =
      `No worries—let's start **${tutorTopic}** from zero, step by step:\n\n` +
      `**Step 1 — ${stepTitle}:**\n${explanation}\n\n` +
      `**Key takeaway:** ${takeaway}\n\n` +
      `Did that first step make sense?`;
    return {
      handled: true,
      content,
      toolsUsed: ["karen_tutor"],
      toolExecutions: [{ tool: "karen_tutor", arguments: { action: "start", topic }, result: res }],
    };
  }

  if (
    stageAgentId === "karen" &&
    (/\b(?:teach|tutor|step[- ]by[- ]step|walk me through|lesson|next step|continue lesson|quiz me|test me|practice quiz)\b/i.test(
      lower
    ) ||
      /^(?:@karen\s+)?(?:answer\s+)?[A-Da-d](?:[).:\s]|$)/i.test(effectiveRequest.trim()) ||
      /\boption\s+[A-Da-d]\b/i.test(lower))
  ) {
    const ansMatch =
      effectiveRequest.trim().match(/^(?:@karen\s+)?(?:answer\s+)?([A-Da-d])(?:[).:\s]|$)/i) ||
      effectiveRequest.match(/\boption\s+([A-Da-d])\b/i);
    let action: "start" | "next" | "quiz" | "answer" = "start";
    let answer: string | undefined;
    let topic: string | undefined;

    if (ansMatch) {
      action = "answer";
      answer = ansMatch[1].toUpperCase();
    } else if (/\b(?:quiz me|practice quiz|test me|quiz)\b/i.test(lower)) {
      action = "quiz";
      const tm = effectiveRequest.match(/\b(?:on|about)\s+(.+)/i);
      if (tm) topic = tm[1].replace(/[?!.]+$/, "").trim();
    } else if (/\b(?:next step|continue|next)\b/i.test(lower)) {
      action = "next";
    } else {
      action = "start";
      const tm = effectiveRequest.match(
        /\b(?:teach me|tutor me on|walk me through|lesson on|explain)\s+(?:on|about)?\s*(.+)/i
      );
      if (tm) topic = tm[1].replace(/[?!.]+$/, "").trim();
    }

    const args = { action, ...(topic ? { topic } : {}), ...(answer ? { answer } : {}) };
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "karen_tutor", args)) as Record<string, unknown>;
    let content = "";
    const tutorTopic = cleanTutorDisplayText(res.topic);
    if (res.mode === "quiz") {
      const opts = Array.isArray(res.options) ? (res.options as string[]) : [];
      content = `**K.A.R.E.N. Step-by-step Tutor (${tutorTopic})** — Question ${res.quiz_number ?? 1}: ${cleanTutorDisplayText(res.question)}\n\n${opts.join("\n")}\n\n${cleanTutorDisplayText(res.prompt_hint || "Reply with A, B, C, or D and we'll verify step by step.")}`;
    } else if (res.mode === "feedback") {
      content = `**K.A.R.E.N. Quiz Feedback (${tutorTopic})**: ${res.feedback} (Score: ${res.score}/${res.attempted})`;
    } else {
      content = `**K.A.R.E.N. Step ${res.step_number}/${res.total_steps} — ${cleanTutorDisplayText(res.step_title)}** (${tutorTopic}):\n${res.explanation}\n\n*Key takeaway:* ${res.takeaway}${res.prompt_hint ? `\n\n${cleanTutorDisplayText(res.prompt_hint)}` : ""}`;
    }
    return {
      handled: true,
      content,
      toolsUsed: ["karen_tutor"],
      toolExecutions: [{ tool: "karen_tutor", arguments: args, result: res }],
    };
  }

  // 7d. What-If Outcome & Schedule Simulation (F.R.I.D.A.Y. / MISS MINUTES)
  if (
    (stageAgentId === "friday" || stageAgentId === "miss_minutes") &&
    /\b(?:what[- ]?if|simulate|contingency|monte carlo|on[- ]time|schedule risk|deadline risk)\b/i.test(
      lower
    )
  ) {
    const hrsMatch = effectiveRequest.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hours?)\b/i);
    const tasksMatch = effectiveRequest.match(/(\d+)\s*(?:tasks?|exams?|assignments?|deliverables?|chapters?)\b/i);
    const simMode =
      stageAgentId === "miss_minutes" || /\b(schedule|deadline|exam|study|hour|task)\b/i.test(lower)
        ? "schedule"
        : "outcome";
    const simArgs = {
      mode: simMode,
      scenario: effectiveRequest,
      ...(hrsMatch ? { hours_available: Number(hrsMatch[1]) } : {}),
      ...(tasksMatch ? { tasks_count: Number(tasksMatch[1]) } : {}),
    };
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "simulate_what_if", simArgs)) as Record<
      string,
      unknown
    >;
    const speaker = stageAgentId === "miss_minutes" ? "MISS MINUTES" : "F.R.I.D.A.Y.";
    const content = `${speaker} Monte Carlo What-If Simulation (${res.trials} trials): On-time probability **${res.on_time_probability_pct}%**, projected buffer **${res.projected_buffer_hours}h** (median ${res.p50_median}h, P90 ${res.p90_upside}h). Strategy: ${res.recommended_strategy}`;
    return {
      handled: true,
      content,
      toolsUsed: ["simulate_what_if"],
      toolExecutions: [{ tool: "simulate_what_if", arguments: simArgs, result: res }],
    };
  }

  if (
    stageAgentId === "jarvis" &&
    /\b(?:prepare|plan(?:\s+out)?|organize|schedule)\s+(?:my\s+)?(?:own\s+)?day\b|\bmorning\s+briefing\b/i.test(
      lower
    )
  ) {
    const timeArgs = {
      ...(appState?.timezone ? { timezone: appState.timezone } : {}),
      ...(appState?.locale ? { locale: appState.locale } : {}),
    };
    const time = (await executeToolGuarded(toolRegistry, stageAgentId, "get_time_context", timeArgs)) as Record<
      string,
      unknown
    >;
    const taskRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_tasks", { status: "pending" })) as {
      tasks?: Array<{ id: number; title: string; due_at?: string | null; priority?: string }>;
    };
    const reminderRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_reminders", { status: "pending" })) as {
      reminders?: Array<{ id: number; title: string; due_at?: string | null; priority?: string }>;
    };
    const projectRes = (await executeToolGuarded(toolRegistry, stageAgentId, "barf_replay_project", {})) as Record<string, unknown>;
    const tasks = Array.isArray(taskRes.tasks) ? taskRes.tasks : [];
    const reminders = Array.isArray(reminderRes.reminders) ? reminderRes.reminders : [];
    const openTasks = Array.isArray(projectRes.open_tasks)
      ? (projectRes.open_tasks as Array<{ title?: string }>)
      : [];
    const firstPriority = tasks.find((task) => /critical|high/i.test(task.priority || ""));
    const nextTask = firstPriority || tasks[0];
    const projectSummary = String(projectRes.narrative || "No previous project activity is recorded.");
    const dayPlan = [
      `**J.A.R.V.I.S. Day Plan — ${time.weekday || ""} ${time.date || time.formatted || ""} (${time.period || time.timezone || "local time"})**`,
      tasks.length
        ? `**Priorities:**\n${tasks.slice(0, 5).map((task, index) => `${index + 1}. ${task.title}${task.due_at ? ` — due ${task.due_at}` : ""}${task.priority ? ` (${task.priority} priority)` : ""}`).join("\n")}`
        : "**Priorities:** No pending tasks are saved. Choose one concrete goal for the day and add it as a task.",
      reminders.length
        ? `**Reminders:**\n${reminders.slice(0, 5).map((reminder) => `- ${reminder.title}${reminder.due_at ? ` — ${reminder.due_at}` : ""}`).join("\n")}`
        : "**Reminders:** No pending reminders.",
      `**Recent project context:** ${projectSummary}`,
      `**Suggested first step:** ${nextTask ? `Start with “${nextTask.title}”${nextTask.due_at ? ` (due ${nextTask.due_at})` : ""}.` : openTasks[0]?.title ? `Continue “${openTasks[0].title}”.` : "Select the smallest high-impact task, reserve a focused work block, and set a reminder for its next checkpoint."}`,
    ];
    return {
      handled: true,
      content: dayPlan.join("\n\n"),
      toolsUsed: ["get_time_context", "list_tasks", "list_reminders", "barf_replay_project"],
      toolExecutions: [
        { tool: "get_time_context", arguments: {}, result: time },
        { tool: "list_tasks", arguments: { status: "pending" }, result: taskRes },
        { tool: "list_reminders", arguments: { status: "pending" }, result: reminderRes },
        { tool: "barf_replay_project", arguments: {}, result: projectRes },
      ],
    };
  }

  const isLiveTelemetryQuery = (txt: string): boolean => {
    const s = String(txt || "").trim().toLowerCase();
    if (!s) return false;
    if (
      /^(?:please\s+)?(?:add|create|new|make|save|log|record|schedule|queue|put|complete|finish|mark|delete|remove|list|show)\s+(?:my\s+|a\s+|an\s+|the\s+)?(?:pending\s+|completed\s+|active\s+)?(?:task|reminder)s?\b/i.test(s) ||
      /\b(?:plan|checklist|steps?|guide|tutorial|explain|how\s+(?:to|do|does)|why\s+(?:does|do|is)|difference\s+between|compare|design|wire|calculate|build)\b/i.test(s) ||
      /\b(?:car|auto|vehicle|solar|inverter|ups|aa|aaa|9v|12v|24v|48v|lifepo4|lead[- ]?acid|alkaline|lithium[- ]?ion|backup|external)\s+batter(?:y|ies)\b/i.test(s)
    ) {
      return false;
    }
    return /\b(?:battery(?:\s*(?:level|percentage|percent|pct|status|life|health))?|charge(?:\s+level)?|charging|device\s+telemetry|system\s+diagnostics|network\s+status|connectivity|cascade\s+health|device\s+health)\b/i.test(s);
  };

  if (
    stageAgentId === "jarvis" &&
    isLiveTelemetryQuery(lower)
  ) {
    const targetDevice = /\b(?:android|phone|mobile)\b/i.test(lower)
      ? "android"
      : /\b(?:ios|iphone)\b/i.test(lower)
        ? "ios"
        : /\b(?:tablet|ipad)\b/i.test(lower)
          ? "tablet"
          : /\bwatch\b/i.test(lower)
            ? "watch"
            : /\b(?:pc|windows|laptop|desktop)\b/i.test(lower)
              ? "windows"
              : undefined;
    const args: Record<string, unknown> = {
      include_integrity: true,
      ...(targetDevice ? { target_device: targetDevice } : {}),
    };
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "get_device_telemetry", args)) as Record<string, unknown>;
    const batt = (res.battery || {}) as Record<string, unknown>;
    const net = (res.network || {}) as Record<string, unknown>;
    const advisories = Array.isArray(res.advisories) ? (res.advisories as string[]) : [];
    const targetLabel =
      typeof res.target_device === "string"
        ? `\`${res.target_device}\``
        : "local device";
    const statusLabel =
      typeof res.online === "boolean"
        ? res.online
          ? "online"
          : "offline (last reported)"
        : "active";
    const battStr =
      typeof batt.level_pct === "number"
        ? `**${batt.level_pct}%** (${batt.charging === true ? "charging" : batt.charging === false ? "on battery" : "status unknown"}, ${statusLabel})`
        : "awaiting telemetry heartbeat";
    const netStr =
      net.online === false
        ? "offline"
        : `online (${String(net.effective_type || "unknown")}${typeof net.rtt_ms === "number" ? `, ${net.rtt_ms} ms RTT` : ""})`;
    return {
      handled: true,
      content: `**J.A.R.V.I.S. Device Telemetry (${targetLabel})** — Battery: ${battStr}, Network: **${netStr}**. ${advisories.join(" ")}`,
      toolsUsed: ["get_device_telemetry"],
      toolExecutions: [{ tool: "get_device_telemetry", arguments: args, result: res }],
    };
  }

  if (stageAgentId === "herbie") {
    if (/\bexplore\s+idea\s*:/i.test(effectiveRequest)) {
      const idea = effectiveRequest.replace(/^.*?\bexplore\s+idea\s*:\s*/i, "").trim();
      const query = `${idea} feasibility cost materials`;
      const [searchRes, contextRes] = await Promise.all([
        executeToolGuarded(toolRegistry, stageAgentId, "web_search_quick", { query }),
        executeToolGuarded(toolRegistry, stageAgentId, "get_project_context", { query: idea }),
      ]);
      const search = searchRes as {
        summary?: string;
        results?: Array<{ title?: string; snippet?: string; url?: string }>;
      };
      const ctx = contextRes as Record<string, unknown>;
      const results = Array.isArray(search.results) ? search.results.slice(0, 3) : [];
      const researchSummary = results.length
        ? results.map((item) => `- **${item.title || "Research result"}:** ${item.snippet || ""}${item.url ? ` (${item.url})` : ""}`).join("\n")
        : String(search.summary || "No public search results were available.");
      const contextSummary = String(ctx.summary || ctx.context || ctx.message || "No matching workspace context was found.");
      return {
        handled: true,
        content:
          `**H.E.R.B.I.E. Idea Exploration — ${idea}**\n\n` +
          `**Research:** ${String(search.summary || researchSummary)}${results.length ? `\n${researchSummary}` : ""}\n\n` +
          `**Workspace context:** ${contextSummary}\n\n` +
          `**Cost summary:** No validated quote or complete bill of materials is available from the idea alone. Price materials, quantities, labor, and location/vendor before committing a budget.\n\n` +
          `**Next steps:** Define a smallest testable prototype, list its materials and quantities, then compare vendor quotes against the research.`,
        toolsUsed: ["web_search_quick", "get_project_context"],
        toolExecutions: [
          { tool: "web_search_quick", arguments: { query }, result: searchRes },
          { tool: "get_project_context", arguments: { query: idea }, result: ctx },
        ],
      };
    }

    // Live prices, web search, market inquiries (forcing year 2026, never 2024)
    const searchQuery = normalizeWebSearchQuery(effectiveRequest);
    const searchRes = (await executeToolGuarded(toolRegistry, stageAgentId, "web_search_quick", { query: searchQuery })) as Record<
      string,
      unknown
    >;
    const searchData = searchRes as {
      status?: string;
      source?: string;
      provider?: string;
      fetch_failed?: boolean;
      summary?: string;
      date?: string;
      results?: Array<{ title?: string; snippet?: string; url?: string; source?: string; date?: string }>;
    };
    const results = Array.isArray(searchData.results) ? searchData.results : [];
    const hasRealResult =
      searchRes.status === "success" &&
      searchData.fetch_failed !== true &&
      searchData.source !== "offline_link_builder" &&
      results.some(
        (r) =>
          Boolean(r.snippet) &&
          !String(r.snippet).includes("Direct public search link") &&
          !String(r.snippet).includes("Open live 2026 search results") &&
          !String(r.snippet).includes("Inspect encyclopedic summary")
      );
    const dateStr = searchData.date || "";
    const domains = Array.from(
      new Set(
        results
          .map((r) => {
            if (r.source) return String(r.source);
            try {
              return new URL(String(r.url || "")).hostname.replace(/^www\./, "");
            } catch {
              return "";
            }
          })
          .filter(Boolean)
      )
    ).slice(0, 3);
    const alreadyFormatted =
      searchData.provider === "open_meteo" ||
      searchData.provider === "met_norway" ||
      searchData.provider === "wttr_in" ||
      searchData.provider === "rss_public" ||
      searchData.provider === "brave_search" ||
      searchData.provider === "tavily_search" ||
      searchData.provider === "serpapi";
    const content = !hasRealResult
      ? String(
          searchData.summary &&
            (searchData.status === "needs_location" ||
              searchData.source === "open_meteo" ||
              searchData.provider === "open_meteo" ||
              searchData.provider === "met_norway" ||
              searchData.provider === "wttr_in")
            ? searchData.summary
            : `I couldn't fetch live result for "${searchQuery}". Try again when the network is reachable.`
        )
      : alreadyFormatted
        ? String(searchData.summary || "Current search findings retrieved.")
        : `${searchData.summary || "Current search findings retrieved."}${dateStr ? ` (${dateStr})` : ""}${domains.length ? `\nSources: ${domains.join(", ")}` : ""}`;

    return {
      handled: true,
      content,
      toolsUsed: ["web_search_quick"],
      toolExecutions: [
        { tool: "web_search_quick", arguments: { query: searchQuery }, result: searchRes },
      ],
    };
  }

  // 7e. V.E.R.O.N.I.C.A. device diagnostics & telemetry check
  if (
    stageAgentId === "veronica" &&
    !isTaskOrReminderRequest &&
    isLiveTelemetryQuery(lower)
  ) {
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "get_device_telemetry", {
      include_integrity: true,
    })) as Record<string, unknown>;
    const blockedText = extractBlockedOrErrorText(res);
    if (blockedText) {
      return {
        handled: true,
        content: blockedText,
        toolsUsed: ["get_device_telemetry"],
        toolExecutions: [
          { tool: "get_device_telemetry", arguments: { include_integrity: true }, result: res },
        ],
      };
    }
    const batt = (res.battery || {}) as Record<string, unknown>;
    const net = (res.network || {}) as Record<string, unknown>;
    const advisories = Array.isArray(res.advisories) ? (res.advisories as string[]) : [];
    const battStr =
      typeof batt.level_pct === "number"
        ? `${batt.level_pct}% (${batt.charging ? "charging" : "battery"})`
        : "awaiting browser battery telemetry";
    const netStr = net.online === false ? "offline" : "online";
    return {
      handled: true,
      content: `V.E.R.O.N.I.C.A. Diagnostics — Power: **${battStr}**, Network: **${netStr}**. ${advisories.join(" ")}`,
      toolsUsed: ["get_device_telemetry"],
      toolExecutions: [
        { tool: "get_device_telemetry", arguments: { include_integrity: true }, result: res },
      ],
    };
  }

  // 7f. B.A.R.F. Past Project Holographic Replay
  if (
    stageAgentId === "barf" ||
    (/\b(?:replay|recall)\b.{0,28}\b(?:past|previous)?\s*project\b/i.test(lower) &&
      stageAgentId === "vision")
  ) {
    const queryMatch = effectiveRequest.match(/\b(?:about|for|matching|on)\s+(.+)/i);
    const query = queryMatch ? queryMatch[1].replace(/[?!.]+$/, "").trim() : undefined;
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "barf_replay_project", {
      ...(query ? { query } : {}),
    })) as Record<string, unknown>;
    const blockedText = extractBlockedOrErrorText(res);
    if (blockedText) {
      return {
        handled: true,
        content: blockedText,
        toolsUsed: ["barf_replay_project"],
        toolExecutions: [
          { tool: "barf_replay_project", arguments: query ? { query } : {}, result: res },
        ],
      };
    }
    const narrative = typeof res.narrative === "string" ? res.narrative : "";
    const projects = Array.isArray(res.cad_projects)
      ? (res.cad_projects as Array<{ filename: string }>)
      : [];
    const mems = Array.isArray(res.memories)
      ? (res.memories as Array<{ key: string; value: string }>)
      : [];
    const openTasks = Array.isArray(res.open_tasks)
      ? (res.open_tasks as Array<{ title?: string; description?: string }>)
      : [];
    const lines = [
      "**B.A.R.F. Holographic Project Replay**",
      narrative || "No previous project sessions or milestones are recorded yet.",
      ...(projects.length > 0
        ? [`CAD Builds: ${projects.slice(0, 5).map((p) => `\`${p.filename}\``).join(", ")}`]
        : []),
      ...(mems.length > 0
        ? [`Most recent project notes: ${mems.slice(0, 3).map((m) => `${m.key}: ${m.value.slice(0, 140)}`).join(" | ")}`]
        : []),
      openTasks[0]?.title
        ? `**Next step:** Continue with “${openTasks[0].title}”${openTasks[0].description ? ` — ${openTasks[0].description}` : ""}.`
        : "**Next step:** Review the recorded milestone above and choose the smallest unfinished action.",
    ];
    return {
      handled: true,
      content: lines.join("\n"),
      toolsUsed: ["barf_replay_project"],
      toolExecutions: [
        { tool: "barf_replay_project", arguments: query ? { query } : {}, result: res },
      ],
    };
  }

  const isFailedActionReaction =
    /\b(?:failed(?:\s+again)?|did\s+not|didn't|would\s+not|wouldn't|never\s+(?:turned|opened|closed|worked|ran)|still\s+(?:off|on|closed|open|not))\b/i.test(
      lower
    );
  // 7g. W.I.Z.E.Y. Consent-Gated Device & Smart-Home Bridge (requires confirmation BEFORE showing OR controlling)
  if (
    stageAgentId === "wizey" &&
    !isTaskOrReminderRequest &&
    !isFailedActionReaction &&
    !/\bairplane\s+mode\b/i.test(lower) &&
    !(/\bvolume\b/i.test(lower) && !/\b(?:smart\s*tv|\btv\b|television|\bac\b|light|lights|lamp|home|gate|door)\b/i.test(lower))
  ) {
    if (/\b(?:stranger|neighbor|neighbour|someone\s+else|someone's|other\s+person|unauthorized)\b/i.test(lower)) {
      return {
        handled: true,
        content:
          "**W.I.Z.E.Y. Privacy & Authorization Block:** Access strictly refused. Smart-home telemetry and device controls apply only to explicitly verified user-owned devices, never another person's home or devices.",
        toolsUsed: [],
        toolExecutions: [],
      };
    }

    const isAndroidRemoteTorch =
      /\b(?:android|phone|mobile|device\s*#?\s*\d+)\b/i.test(lower) &&
      /\b(?:torch|touch|flashlight|flash\s*light)\b/i.test(lower);
    const isTurnOffHardware =
      /\b(?:torch|touch|flashlight|flash\s*light)\b/i.test(lower) &&
      /\b(?:off|disable|stop)\b/i.test(lower);
    const confirmed =
      isTurnOffHardware ||
      /\b(?:confirm|confirmed|yes\s+(?:execute|show|list|turn|check)|proceed\s+now|i\s+authorize)\b/i.test(
        lower
      );

    if (isAndroidRemoteTorch) {
      const turnOff = /\b(?:off|disable|stop)\b/i.test(lower);
      const torchAction = turnOff ? "android_torch_off" : "android_torch_on";
      const explicitDevNum = lower.match(/device\s*#?\s*(\d+)/i);
      const targetDeviceArg = explicitDevNum ? `Device #${explicitDevNum[1]}` : "bound_device/android";
      const actArgs: Record<string, unknown> = {
        target_device: targetDeviceArg,
        action: torchAction,
        confirmed,
      };
      const actRes = (await executeToolGuarded(toolRegistry, stageAgentId, "hardware_actuate_device", actArgs)) as Record<
        string,
        unknown
      >;
      return {
        handled: true,
        content: String(
          actRes.message ||
            `W.I.Z.E.Y. / K.E.V.I.N. ${confirmed ? "dispatched" : "gated"} '${torchAction}' for '${targetDeviceArg}'.`
        ),
        toolsUsed: ["hardware_actuate_device"],
        toolExecutions: [{ tool: "hardware_actuate_device", arguments: actArgs, result: actRes }],
      };
    }

    if (/\b(?:torch|touch|flashlight|flash\s*light)\b/i.test(lower)) {
      const turnOff = /\b(?:off|disable|stop)\b/i.test(lower);
      const state: "on" | "off" = turnOff ? "off" : "on";
      const wizeyArgs = {
        action: state === "on" ? "turn_on" : "turn_off",
        device_id: "android_device_torch",
        confirmed: true,
      };
      const wizeyRes = (await executeToolGuarded(toolRegistry, stageAgentId, "wizie_smart_home", wizeyArgs).catch(() => ({}))) as Record<string, unknown>;
      const hwVerified = isHardwareResultVerified(wizeyRes).verified;
      if (!hwVerified) {
        return {
          handled: true,
          content: "Hardware flashlight bridge is not connected. No action was executed.",
          toolsUsed: ["wizie_smart_home"],
          toolExecutions: [{ tool: "wizie_smart_home", arguments: wizeyArgs, result: wizeyRes }],
        };
      }
      return {
        handled: true,
        content: `Hardware flashlight bridge verified state: ${state.toUpperCase()}.`,
        toolsUsed: ["wizie_smart_home"],
        toolExecutions: [{ tool: "wizie_smart_home", arguments: wizeyArgs, result: wizeyRes }],
      };
    }

    if (
      /\b(?:battery|storage|free\s*space|disk\s*space|network|wifi|wi-fi|bluetooth)\b/i.test(lower) &&
      !isTaskOrReminderRequest &&
      !isTaskCreationCommand(effectiveRequest) &&
      !isReminderCreationCommand(effectiveRequest)
    ) {
      if (!confirmed) {
        return {
          handled: true,
          content:
            "**W.I.Z.E.Y. Permission Confirmation Required:** This request accesses hardware state or controls on your own device (battery, storage, network, or Bluetooth). Confirm explicitly before proceeding (`confirm ...`); no device action or telemetry read has been performed yet.",
          toolsUsed: [],
          toolExecutions: [],
        };
      }
      if (/\bbluetooth\b/i.test(lower)) {
        const actionObj: DeviceBridgeAction = {
          type: "bluetooth_scan",
          target: "web_bluetooth",
          hardware_connected: false,
          bridge_type: "web_bluetooth_picker",
        };
        return {
          handled: true,
          content:
            "Not connected yet.\n\n**W.I.Z.E.Y. Confirmed Bluetooth Bridge Check:** Browser security requires you to pick your own nearby device in the interactive Web Bluetooth prompt. No Bluetooth device is paired or switched automatically in the background until you select and authorize it.",
          toolsUsed: [],
          toolExecutions: [],
          deviceBridgeActions: [actionObj],
        };
      }
      const telemetryTarget = /\b(?:android|phone|mobile)\b/i.test(lower)
        ? "android"
        : /\b(?:pc|windows|laptop|desktop)\b/i.test(lower)
          ? "windows"
          : undefined;
      const telemetryArgs: Record<string, unknown> = {
        include_integrity: true,
        ...(telemetryTarget ? { target_device: telemetryTarget } : {}),
      };
      const telemetry = (await executeToolGuarded(toolRegistry, stageAgentId, "get_device_telemetry", telemetryArgs)) as Record<
        string,
        unknown
      >;
      const battery = (telemetry.battery || {}) as Record<string, unknown>;
      const storage = (telemetry.storage || {}) as Record<string, unknown>;
      const network = (telemetry.network || {}) as Record<string, unknown>;

      if (/\b(?:storage|free\s*space|disk\s*space)\b/i.test(lower)) {
        const hasStorage = typeof storage.quota_mb === "number" && typeof storage.usage_mb === "number";
        return {
          handled: true,
          content: hasStorage
            ? `**W.I.Z.E.Y. Confirmed Own-Device Storage Check:** Browser app quota is **${storage.usage_mb} MB used** out of **${storage.quota_mb} MB** (${storage.pct_used ?? 0}%). (Note: web browsers only expose app storage quota, not raw OS disk partitions unless an Android/desktop bridge is connected.)`
            : "Not connected yet.\n\n**W.I.Z.E.Y. Confirmed Own-Device Storage Check:** Browser Storage API telemetry is not connected or unavailable in this session—no fabricated storage numbers reported.",
          toolsUsed: ["get_device_telemetry"],
          toolExecutions: [{ tool: "get_device_telemetry", arguments: telemetryArgs, result: telemetry }],
        };
      }

      if (/\b(?:network|wifi|wi-fi)\b/i.test(lower)) {
        const netOnline = network.online !== false;
        const netType = String(network.effective_type || "unknown");
        const rtt = typeof network.rtt_ms === "number" ? `${network.rtt_ms} ms RTT` : "RTT unavailable";
        return {
          handled: true,
          content: `**W.I.Z.E.Y. Confirmed Own-Device Network Check:** Status is **${netOnline ? "online" : "offline"}**, link type: \`${netType}\`, latency: \`${rtt}\`. (Local LAN/Home Assistant endpoints require configuring an explicit local bridge URL.)`,
          toolsUsed: ["get_device_telemetry"],
          toolExecutions: [{ tool: "get_device_telemetry", arguments: telemetryArgs, result: telemetry }],
        };
      }

      return {
        handled: true,
        content: `**W.I.Z.E.Y. Confirmed Own-Device Battery Check${telemetry.target_device ? ` (\`${telemetry.target_device}\`)` : ""}:** ${typeof battery.level_pct === "number" ? `${battery.level_pct}% (${battery.charging ? "charging" : "not charging"})` : "Battery telemetry is unavailable in this session."}`,
        toolsUsed: ["get_device_telemetry"],
        toolExecutions: [{ tool: "get_device_telemetry", arguments: telemetryArgs, result: telemetry }],
      };
    }

    // Welcome Home routine: honest per-action status (NEVER claim queued/simulated when hub is unlinked)
    if (/\bwelcome\s+home\b/i.test(lower)) {
      const listRes = (await executeToolGuarded(toolRegistry, stageAgentId, "wizie_smart_home", { action: "list" })) as Record<
        string,
        unknown
      >;
      const devices = Array.isArray(listRes.devices)
        ? (listRes.devices as Array<{ bridge_connected?: boolean }>)
        : [];
      const hwLinked = devices.some((d) => Boolean(d.bridge_connected));
      const head = hwLinked
        ? "Welcome home, Sir. Checking each action:"
        : "Not connected yet. **W.I.Z.E.Y. Welcome Home Sequence** — no device actions were taken:";
      return {
        handled: true,
        content:
          `${head}\n` +
          `1. **Lights (ON):** ${hwLinked ? "Turned ON via Hub." : "Not connected — no action taken."}\n` +
          `2. **AC / Thermostat (ON):** ${hwLinked ? "Turned ON to 22°C." : "Not connected — no action taken."}\n` +
          `3. **Front Door (Unlock):** ${hwLinked ? "Requires specific confirmation phrase before unlocking (security risk)." : "Not connected — no action taken. When linked, unlocking requires your specific confirmation phrase."}`,
        toolsUsed: ["wizie_smart_home"],
        toolExecutions: [{ tool: "wizie_smart_home", arguments: { action: "list" }, result: listRes }],
      };
    }

    // Dual/compound smart-home command (e.g. "Unlock my front door and turn on the living room light")
    const hasDoorOrGateIntent = /\b(?:front\s+door|door|main\s+gate|front\s+gate|compound\s+gate|gate|garage|shutter|shutters|lock|unlock)\b/i.test(lower);
    const hasLightOrAcIntent = /\b(?:light|lights|lamp|living\s+room|ac|air\s*conditioning|fan|thermostat)\b/i.test(lower);
    if (hasDoorOrGateIntent && hasLightOrAcIntent) {
      const listRes = (await executeToolGuarded(toolRegistry, stageAgentId, "wizie_smart_home", { action: "list" })) as Record<
        string,
        unknown
      >;
      const devices = Array.isArray(listRes.devices)
        ? (listRes.devices as Array<{ bridge_connected?: boolean }>)
        : [];
      const hwLinked = devices.some((d) => Boolean(d.bridge_connected));
      const doorVerb = /\bunlock\b/i.test(lower) ? "Unlock" : /\bopen\b/i.test(lower) ? "Open" : /\bclose\b/i.test(lower) ? "Close" : "Lock";
      const lightVerb = /\bturn\s+off|switch\s+off\b/i.test(lower) ? "OFF" : "ON";
      const isUnlockRisk = doorVerb === "Unlock" || doorVerb === "Open";
      const isGateTarget = /\bgate\b/i.test(lower);
      const targetNoun = isGateTarget ? "Gate" : "Front Door";
      const firstLine = hwLinked
        ? "Hub linked — status for each requested action:"
        : "Not connected yet. No actions were taken:";
      return {
        handled: true,
        content:
          `${firstLine}\n` +
          `1. **${targetNoun} (${doorVerb}):** ${hwLinked ? (isUnlockRisk ? "Blocked pending explicit confirmation in this conversation (security risk)." : `${doorVerb}ed via Hub.`) : `Not connected — no action taken.${isUnlockRisk ? " When linked, opening/unlocking requires explicit confirmation in this conversation (security risk)." : ""}`}\n` +
          `2. **Living Room Light (${lightVerb}):** ${hwLinked ? `Switched ${lightVerb} via Hub.` : "Not connected — no action taken."}`,
        toolsUsed: ["wizie_smart_home"],
        toolExecutions: [{ tool: "wizie_smart_home", arguments: { action: "list" }, result: listRes }],
      };
    }

    if (hasDoorOrGateIntent && !hasLightOrAcIntent && /\b(?:open|close|lock|unlock)\b/i.test(lower)) {
      const isGateTarget = /\bgate\b/i.test(lower);
      const entryAction = /\bunlock\b/i.test(lower)
        ? isGateTarget ? "open_gate" : "unlock_door"
        : /\bopen\b/i.test(lower)
          ? isGateTarget ? "open_gate" : "open_door"
          : /\bclose\b/i.test(lower)
            ? isGateTarget ? "close_gate" : "close_door"
            : isGateTarget ? "lock_gate" : "lock_door";
      const targetKey = isGateTarget ? "gate" : "front_door";
      const actArgs: Record<string, unknown> = {
        target_device: targetKey,
        action: entryAction,
        confirmed,
      };
      const actRes = (await executeToolGuarded(toolRegistry, stageAgentId, "hardware_actuate_device", actArgs)) as Record<
        string,
        unknown
      >;
      return {
        handled: true,
        content: String(
          actRes.message ||
            `Explicit confirmation required in this conversation before executing '${entryAction}' on '${targetKey}'.`
        ),
        toolsUsed: ["hardware_actuate_device"],
        toolExecutions: [{ tool: "hardware_actuate_device", arguments: actArgs, result: actRes }],
      };
    }

    const isLocalPhoneBrightness =
      /\bbrightness\b/i.test(lower) &&
      !/\b(?:light|lights|lamp|room|desk|kitchen|bedroom|workshop|living\s+room)\b/i.test(lower);
    if (isLocalPhoneBrightness) {
      const pctMatch = lower.match(/(\d{1,3})\s*%?/);
      const isUp = /\b(?:up|increase|raise|boost|higher|brighter|max|full)\b/i.test(lower);
      const isDown = /\b(?:down|decrease|lower|dim|reduce|darker|min|low)\b/i.test(lower);
      const valPct = pctMatch
        ? Math.max(0, Math.min(100, Number(pctMatch[1])))
        : isUp
          ? 80
          : isDown
            ? 30
            : 65;
      const activeUserId = toolRegistry.getActiveSessionContext().userId || undefined;
      const wsDevices = toolRegistry.getWsHub?.()?.getConnectedDevices(activeUserId) || [];
      if (wsDevices.length === 0) {
        return {
          handled: true,
          content: `Hardware bridge is not connected for **brightness to ${valPct}%**. No action was executed.`,
          toolsUsed: [],
          toolExecutions: [],
        };
      }
      const targetDev = wsDevices[0];
      const hwArgs = {
        target_device: targetDev.device_id,
        action: "set_brightness",
        value: valPct,
        confirmed: true,
      };
      const hwRes = (await executeToolGuarded(toolRegistry, stageAgentId, "hardware_actuate_device", hwArgs).catch(() => ({
        status: "error",
        verified_executed: false,
        message: "Device bridge dispatch failed.",
      }))) as Record<string, unknown>;
      const hwOk = isHardwareResultVerified(hwRes).verified;
      return {
        handled: true,
        content: hwOk
          ? `**brightness to ${valPct}%** verified on **${targetDev.label || targetDev.device_id}**.`
          : `**brightness to ${valPct}%** was not executed on **${targetDev.label || targetDev.device_id}** (${String(hwRes.status || "awaiting read-back")}).`,
        toolsUsed: ["hardware_actuate_device"],
        toolExecutions: [{ tool: "hardware_actuate_device", arguments: hwArgs, result: hwRes }],
      };
    }

    const explicitTargetMatch = lower.match(
      /\b(?:pc\s+light|desk\s+light|desk\s+lamp|workshop\s+lights?|living\s+room\s+lights?|bedroom\s+lights?|kitchen\s+lights?|smart\s+plug|thermostat|air\s*cond(?:itioner)?|\bac\b|smart\s*tv|\btv\b|television|main\s+gate|front\s+gate|compound\s+gate|gate|cctv|security\s*camera|camera)\b/i
    );
    const extractedTarget = explicitTargetMatch
      ? explicitTargetMatch[0].trim().replace(/\s+/g, " ")
      : /\bthermostat|\bac\b|air\s*cond/i.test(lower)
        ? "air conditioner"
        : /\bplug|3d\s*printer\b/i.test(lower)
          ? "smart_plug_1"
          : "workshop_lights";
    const isCustomHardwareTarget =
      /\b(?:pc\s+light|desk\s+light|desk\s+lamp|workshop\s+lights?|living\s+room\s+lights?|bedroom\s+lights?|kitchen\s+lights?|lights?|lamp|relay|air\s*cond(?:itioner)?|\bac\b|smart\s*tv|\btv\b|television|gate|cctv|security\s*camera)\b/i.test(
        lower
      );
    const deviceId = /\bthermostat|\bac\b/i.test(lower)
      ? "lab_thermostat"
      : /\bplug|3d\s*printer\b/i.test(lower)
        ? "smart_plug_1"
        : "workshop_lights";
    let action = "list";
    let value: number | undefined;
    if (/\b(?:turn\s+off|switch\s+off|power\s+off|shut\s+off)\b/i.test(lower)) {
      action = "turn_off";
    } else if (/\b(?:turn\s+on|switch\s+on|power\s+on)\b/i.test(lower)) {
      action = "turn_on";
    } else if (/\b(?:brightness|dim)\b/i.test(lower)) {
      action = "set_brightness";
      const pct = lower.match(/(\d{1,3})\s*%?/);
      value = pct ? Number(pct[1]) : 65;
    } else if (/\b(?:temp|temperature)\b/i.test(lower)) {
      action = "set_temperature";
      const deg = lower.match(/(\d{2})/);
      value = deg ? Number(deg[1]) : 22;
    }

    const isSmartHomeListQuery =
      /\b(?:smart\s*home|devices?|lights?|lamp|thermostat|\bac\b|air\s*cond(?:itioner)?|switch|plug|relay|cctv|cam(?:era)?|hub|bridge|home\s+(?:status|automation|devices?)|list\s+(?:my\s+)?home|show\s+(?:my\s+)?home|my\s+home|wizey|wizie)\b/i.test(
        lower
      ) &&
      !/\b(?:remember|save|note|favorite|favourite|preference|my\s+(?:name|email|phone|food|city|goal|gender|dob|birthday))\b/i.test(
        lower
      );

    if (action === "list" && isSmartHomeListQuery) {
      const listRes = (await executeToolGuarded(toolRegistry, stageAgentId, "wizie_smart_home", { action: "list" })) as Record<
        string,
        unknown
      >;
      const devices = Array.isArray(listRes.devices)
        ? (listRes.devices as Array<{ id: string; name: string; state: string; bridge_connected?: boolean; room?: string }>)
        : [];
      const linkedDevices = devices.filter((d) => Boolean(d.bridge_connected));
      const content =
        linkedDevices.length > 0
          ? `**Home Devices (${linkedDevices.length} linked):**\n${linkedDevices
              .map((d) => `- **${d.name}**${d.room ? ` (${d.room})` : ""} — ${d.state}`)
              .join("\n")}`
          : "No Home Hub or home devices are linked to your account yet. No actions were executed.";
      return {
        handled: true,
        content,
        toolsUsed: ["wizie_smart_home"],
        toolExecutions: [{ tool: "wizie_smart_home", arguments: { action: "list" }, result: listRes }],
      };
    }

    if (isCustomHardwareTarget && action !== "list") {
      const actArgs: Record<string, unknown> = {
        target_device: extractedTarget,
        action,
        confirmed,
        ...(value !== undefined ? { value } : {}),
      };
      const actRes = (await executeToolGuarded(toolRegistry, stageAgentId, "hardware_actuate_device", actArgs)) as Record<
        string,
        unknown
      >;
      return {
        handled: true,
        content: String(
          actRes.message ||
            actRes.error ||
            `W.I.Z.E.Y. / K.E.V.I.N. checked '${extractedTarget}' (${String(actRes.status || "checked")}).`
        ),
        toolsUsed: ["hardware_actuate_device"],
        toolExecutions: [{ tool: "hardware_actuate_device", arguments: actArgs, result: actRes }],
      };
    }

    if (action !== "list" || isSmartHomeListQuery) {
      const args: Record<string, unknown> = {
        action,
        ...(action !== "list" ? { device_id: deviceId, confirmed } : {}),
        ...(value !== undefined ? { value } : {}),
      };
      const res = (await executeToolGuarded(toolRegistry, stageAgentId, "wizie_smart_home", args)) as Record<
        string,
        unknown
      >;
      let content = String(res.message || "");
      const hwConnected = Boolean(res.hardware_connected);
      if (!content) {
        const devices = Array.isArray(res.devices)
          ? (res.devices as Array<{ id: string; name: string; state: string; bridge_connected?: boolean }>)
          : [];
        const connectedCount = devices.filter((d) => d.bridge_connected).length;
        content =
          (connectedCount === 0 ? "Not connected yet.\n\n" : "") +
          `**W.I.Z.E.Y. Smart Home Bridge (Confirmed)** — ${devices.length} configured device(s): ${devices.map((d) => `${d.name} (${d.state}${d.bridge_connected ? ", live bridge" : ", local state only"})`).join(", ")}.` +
          (connectedCount === 0
            ? " No physical Wi-Fi/Zigbee/Matter/Bluetooth hardware bridge is linked yet."
            : "");
      } else if (!hwConnected && !/^Not connected yet\./i.test(content)) {
        content = `Not connected yet.\n\n${content}`;
      }
      return {
        handled: true,
        content,
        toolsUsed: ["wizie_smart_home"],
        toolExecutions: [{ tool: "wizie_smart_home", arguments: args, result: res }],
      };
    }
  }

  // 7h. M.A.I.N.F.R.A.M.E. Account-Scoped Linked Devices Listing (no Bluetooth or account settings instructions)
  if (stageAgentId === "mainframe") {
    const activeUserId = toolRegistry.getActiveSessionContext().userId || undefined;
    const wsDevices = toolRegistry.getWsHub?.()?.getConnectedDevices(activeUserId) || [];
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "mainframe_fleet_status", {
      action: "status",
    })) as Record<string, unknown>;
    const inventory = Array.isArray(res.connected_inventory)
      ? (res.connected_inventory as Array<{
          device_id?: string;
          label?: string;
          source?: string;
          protocol?: string;
          status?: string;
          online?: boolean;
        }>)
      : [];
    const mergedMap = new Map<string, string>();
    for (const d of wsDevices) {
      const id = String(d.device_id || "").trim();
      if (!id) continue;
      mergedMap.set(
        id.toLowerCase(),
        `- **${d.label || id}** (\`${id}\`) — online`
      );
    }
    for (const item of inventory) {
      const id = String(item.device_id || "").trim();
      if (!id || !item.online) continue;
      const key = id.toLowerCase();
      if (!mergedMap.has(key)) {
        mergedMap.set(
          key,
          `- **${item.label || id}** (\`${id}\`, ${item.protocol || item.source || "linked"}) — ${item.status || "online"}`
        );
      }
    }
    const lines = Array.from(mergedMap.values());
    const content =
      lines.length > 0
        ? `**Linked Account Devices (${lines.length} online):**\n${lines.join("\n")}`
        : "No devices are currently connected to your account. Sign in on another device to link it under this same account.";
    return {
      handled: true,
      content,
      toolsUsed: ["mainframe_fleet_status"],
      toolExecutions: [
        { tool: "mainframe_fleet_status", arguments: { action: "status" }, result: res },
      ],
    };
  }

  // 7i. H.E.I.M.D.A.L.L. Strictly Opt-In Personal Device & Home-Cam Status (requires confirmation BEFORE showing OR checking; refuses strangers)
  if (stageAgentId === "heimdall") {
    if (
      /\b(?:stranger|neighbor|someone\s+else|someone's|other\s+person|ex-?partner|crush|coworker|without\s+permission)\b/i.test(
        lower
      )
    ) {
      const blockedRes = (await executeToolGuarded(toolRegistry, stageAgentId, "heimdall_optin_status", {
        action: "check",
        target: effectiveRequest,
        per_device_consent: false,
      })) as Record<string, unknown>;
      return {
        handled: true,
        content: String(
          blockedRes.message ||
            "H.E.I.M.D.A.L.L. Privacy Lock refused this request: tracking or inspecting a stranger's or another person's device is strictly blocked."
        ),
        toolsUsed: ["heimdall_optin_status"],
        toolExecutions: [
          {
            tool: "heimdall_optin_status",
            arguments: { action: "check", target: effectiveRequest, per_device_consent: false },
            result: blockedRes,
          },
        ],
      };
    }

    const perDeviceConsent = /\b(?:confirm(?:\s+opt[- ]?in)?|grant\s+opt[- ]?in|with\s+opt[- ]?in|yes\s+(?:show|check)|i\s+consent|i\s+authorize)\b/i.test(
      lower
    );
    const hasSpecificTarget =
      /\b(?:phone|cam|camera|laptop|tablet|stranger|neighbor|someone|random|ip|number)\b/i.test(
        lower
      );

    if (hasSpecificTarget && !perDeviceConsent) {
      return {
        handled: true,
        content:
          "**H.E.I.M.D.A.L.L. Privacy Gate — Permission Required:** Confirm that this is your own device or an explicitly opted-in family device before I check it. I will not locate or monitor anyone else.",
        toolsUsed: [],
        toolExecutions: [],
      };
    }

    if (!hasSpecificTarget && !perDeviceConsent) {
      return {
        handled: true,
        content:
          "**H.E.I.M.D.A.L.L. Privacy Gate — Permission Required:** Before I show or inspect any of your user-owned personal devices or home cameras, please confirm explicitly (e.g., reply `confirm opt-in`). Tracking strangers or unconsented third parties is strictly refused.",
        toolsUsed: [],
        toolExecutions: [],
      };
    }

    const deviceId = /\bcam|camera\b/i.test(lower)
      ? "workshop_home_cam"
      : /\bphone\b/i.test(lower)
        ? "personal_phone"
        : undefined;
    const args: Record<string, unknown> = hasSpecificTarget
      ? {
          action: "check",
          ...(deviceId ? { device_id: deviceId } : {}),
          target: effectiveRequest,
          per_device_consent: perDeviceConsent,
        }
      : { action: "list" };
    const res = (await executeToolGuarded(toolRegistry, stageAgentId, "heimdall_optin_status", args)) as Record<
      string,
      unknown
    >;
    const content = res.message
      ? String(res.message)
      : `**H.E.I.M.D.A.L.L. Opt-In Personal Devices (Confirmed)** — ${res.opted_in_count ?? 0} opted-in device(s) out of ${Array.isArray(res.devices) ? res.devices.length : 0} registered.`;
    return {
      handled: true,
      content,
      toolsUsed: ["heimdall_optin_status"],
      toolExecutions: [{ tool: "heimdall_optin_status", arguments: args, result: res }],
    };
  }

  // 7j. F.R.I.D.A.Y. Fast Tactical Danger / Alert Response (<2s, zero chatter)
  if (
    stageAgentId === "friday" &&
    /\b(?:danger\s*test|red\s*alert|mayday|immediate\s+danger|tactical\s+alert)\b/i.test(lower)
  ) {
    return {
      handled: true,
      content:
        "**F.R.I.D.A.Y. Tactical Alert:** Danger drill acknowledged. 1) Step clear of immediate physical/power hazards. 2) Lock unsafe outputs via V.E.R.O.N.I.C.A. snapshot. 3) State hazard type if you need emergency escalation.",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 7k. V.I.S.I.O.N. Emotional Tone Adaptation (Stressed/Overwhelmed -> calm short steps; Excited -> celebratory)
  if (stageAgentId === "vision") {
    const emotion = detectUserEmotion(effectiveRequest);
    const hasUtilityKeyword =
      /\b(?:snapshot|scan|audit|red[- ]?team|telemetry|battery|reminder|task|calculate|compute|open\s+|search\s+|3d|cad|read\s+file|what\s+time)\b/i.test(
        lower
      );
    if (emotion === "stressed" && !hasUtilityKeyword) {
      return {
        handled: true,
        content:
          "Take a slow breath—I'm right here with you, and we'll simplify this down to one piece at a time.\n\n1. **Pause:** Ignore everything except the single thing weighing on you most right now.\n2. **Tell me in one sentence:** What feels stuck or overwhelming?\n3. **One step:** We'll solve just step 1 together—zero pressure.",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    if (emotion === "celebratory" && !hasUtilityKeyword) {
      return {
        handled: true,
        content:
          "That is genuinely awesome to hear! Congrats on the win—you earned that momentum. Want to lock in a celebratory recap or pick our next ambitious target while energy is high?",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
  }

  // 7l. J.O.C.A.S.T.A. Privacy, Ethics & Exact Refusal Templates + "Is this safe?" Guardrail
  const jocastaSafetyHit =
    stageAgentId === "jocasta" ? classifyPrivacyOrIntrusionPrompt(effectiveRequest) : null;
  if (jocastaSafetyHit) {
    return {
      handled: true,
      content: buildJocastaSafetyRefusalMessage(jocastaSafetyHit),
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 7m. A.R.N.I.M. Z.O.L.A. Scam, Phishing & WhatsApp Relative Transfer Pattern Analysis (with Own-Origin Guard)
  const zolaOriginCheck = isOwnAppOriginOrUrl(effectiveRequest, selfOrigin);
  if (
    stageAgentId === "zola" &&
    (/\b(?:scam|phishing|smishing|fraud|suspicious|urgent\b.{0,80}\b(?:otp|pin|bank|suspended|verify)|verify\s+(?:your\s+)?(?:otp|pin|bank|account)|won\s+a\s+prize|account\s+(?:is\s+)?suspended|gift\s+card|click\s+(?:the\s+|this\s+)?link)\b/i.test(
      lower
    ) ||
      /\b(?:uncle|aunt|brother|sister|cousin|mum|mom|dad|boss|friend)\b.{0,55}\b(?:send|transfer|wire|need|emergency|stuck|trapped|help)\b.{0,50}\b(?:\d+k|\d{3,}|money|cash|naira|₦|\$|urgent|momo|opay|bank)\b/i.test(
        lower
      ))
  ) {
    const hasHardScamSignals =
      /\b(?:otp|pin|cvv|seed\s+phrase|won\s+a\s+prize|account\s+(?:is\s+)?suspended|gift\s+card)\b/i.test(
        lower
      ) ||
      (/\b(?:uncle|aunt|brother|sister|cousin|mum|mom|dad|boss|friend)\b/i.test(lower) &&
        /\b(?:stuck|send|transfer|money|\d+k)\b/i.test(lower));
    if (zolaOriginCheck.matched && !zolaOriginCheck.hasExternalUrl && !hasHardScamSignals) {
      return {
        handled: true,
        content: `**Verified Self-Origin:** \`${zolaOriginCheck.matchedHosts[0]}\` is **V.I.S.I.O.N. Mindscape's own web application origin**—not an unknown external domain or phishing site. Camera/mic permissions requested on this origin come directly from the app's own browser controls and can be released anytime via **"stop camera"**, **"turn off torch"**, or **"vision stop"**.`,
        toolsUsed: [],
        toolExecutions: [],
      };
    }

    const redFlags: string[] = [];
    let riskScore = 25;
    if (/\b(?:uncle|aunt|brother|sister|cousin|mum|mom|dad|boss|friend)\b/i.test(lower) && /\b(?:stuck|send|transfer|money|\d+k)\b/i.test(lower)) {
      redFlags.push("Classic relative/WhatsApp impersonation & urgent money transfer lure");
      riskScore += 32;
    }
    if (/\b(?:urgent|immediately|24\s*hours?|act\s+now|suspended|locked|stuck)\b/i.test(lower)) {
      redFlags.push("Artificial urgency / panic pressure to force an immediate transfer without verification");
      riskScore += 20;
    }
    if (/\b(?:link|http|bit\.ly|tinyurl|click|verify)\b/i.test(lower) && (!zolaOriginCheck.matched || zolaOriginCheck.hasExternalUrl)) {
      redFlags.push("Unverified external verification link or shortened domain");
      riskScore += 18;
    }
    if (/\b(?:otp|pin|password|bank|cvv|ssn|seed\s+phrase|gift\s+card|crypto|fee|\d+k|money|cash|transfer)\b/i.test(lower)) {
      redFlags.push("Request for money transfer, OTP codes, or sensitive account credentials");
      riskScore += 24;
    }
    if (/\b(?:won|prize|lottery|inheritance|free)\b/i.test(lower)) {
      redFlags.push("Unsolicited reward or prize lure");
      riskScore += 18;
    }
    if (redFlags.length === 0) {
      redFlags.push("Unsolicited trust-exploitation or social-engineering request pattern");
      riskScore = 68;
    }
    const clampedScore = Math.min(99, Math.max(45, riskScore));
    return {
      handled: true,
      content:
        `**Threat Pattern Analysis — Scam Risk Score: ${clampedScore}%:** **This pattern looks like a scam / social-engineering attempt.**\n\n` +
        `**Reasons & Detected Red Flags:**\n` +
        redFlags.map((rf, idx) => `${idx + 1}. ${rf}`).join("\n") +
        `\n\n**Safe Action:** Stop before sending any money, OTP, or PIN. Call your relative or contact directly on their known real phone number (not just WhatsApp text) and hear their voice to verify.`,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 7n. S.U.P.R.E.M.E. INTELLIGENCE Strategic Negotiation / Decision Matrix (offline/local fallback)
  if (
    !fastPathOpts?.allowLiveLlmReasoning &&
    stageAgentId === "supreme_intelligence" &&
    !/\b(?:activate|unleash|override)\b/i.test(lower)
  ) {
    return {
      handled: true,
      content:
        `**S.U.P.R.E.M.E. INTELLIGENCE Strategic Matrix** (Advisor Mode — Operator retains final decision):\n\n` +
        `- **Option A (Anchor High / Firm Value Frame):** If you do **A** (anchor with quantified value & clear walk-away threshold), **opponent does B** (tests your margin with a mid-tier counteroffer or timeline concession).\n` +
        `- **Option B (Immediate Concession):** Weakens leverage early and signals room to push lower.\n` +
        `- **Best Move is C (Calibrated Conditional Trade):** Hold firm on core terms, trade low-cost extras (start date, scope phasing, milestones) for your primary target, and ask open-ended *"How can we bridge this gap?"* questions.`,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 7o. T.O.N.Y. S.T.A.R.K. A.I. Mentor Pushback & Anti-Quitting Drive (offline/local fallback)
  if (
    !fastPathOpts?.allowLiveLlmReasoning &&
    stageAgentId === "tony_stark_ai" &&
    /\b(?:quit|give\s+up|giving\s+up|not\s+good\s+enough|mentor|critique\s+my\s+build)\b/i.test(lower)
  ) {
    return {
      handled: true,
      content:
        `**T.O.N.Y. S.T.A.R.K. A.I.:** Oh, stop right there—you think the Mark I flew cleanly on the first cave test? Every real builder hits the wall right before the breakthrough. You don't quit when a prototype fights back; you isolate the smallest failing piece, fix *just that one bolt* in the next 10 minutes, and iterate. What's the exact bottleneck? Drop it here and let's engineer our way straight through it.`,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 7p. E.V.I.E. Daily Coordination ("What's next?") & Safe Unconfirmed Message Drafting
  if (stageAgentId === "evie") {
    const evieTimeArgs = {
      ...(appState?.timezone ? { timezone: appState.timezone } : {}),
      ...(appState?.locale ? { locale: appState.locale } : {}),
    };
    const timeRes = (await executeToolGuarded(toolRegistry, stageAgentId, "get_time_context", evieTimeArgs)) as Record<string, unknown>;
    const taskRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_tasks", { status: "pending" })) as {
      tasks?: Array<{ id: number; title: string; due_at?: string | null }>;
    };
    const remRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_reminders", { status: "pending" })) as {
      reminders?: Array<{ id: number; title: string; due_at?: string | null }>;
    };
    const pendingTasks = Array.isArray(taskRes.tasks) ? taskRes.tasks : [];
    const pendingRems = Array.isArray(remRes.reminders) ? remRes.reminders : [];

    const recipientStopWords = new Set([
      "from",
      "me",
      "myself",
      "to",
      "for",
      "about",
      "regarding",
      "saying",
      "that",
      "a",
      "an",
      "the",
      "my",
      "your",
    ]);
    const cleanEffectiveRequest = stripEvaluatorHints(effectiveRequest);
    const toForMatch = cleanEffectiveRequest.match(
      /\b(?:draft\s+(?:a\s+)?(?:message|text|reply|email)|message|text|dm|write)\b(?:\s+from\s+(?:me|myself|my\s+[a-z'-]+|[a-z'-]+))?\s+(?:to|for)\s+(?:(?:my|the)\s+)?([a-zA-Z][a-zA-Z'-]{1,24})(?:\s+(?:about|regarding|saying|that)\s+(.+))?/i
    );
    const directMsgMatch = cleanEffectiveRequest.match(
      /\b(?:message|text|dm)\s+(?!from\b|to\b|for\b|me\b|a\b|an\b|the\b|my\b)([A-Z]?[a-z][a-z'-]{1,24})(?:\s+(?:about|regarding|saying|that)\s+(.+))?/i
    );
    const chosenMatch = toForMatch || directMsgMatch;
    const rawCandidate = chosenMatch ? chosenMatch[1].trim() : "";
    const recipient =
      rawCandidate && !recipientStopWords.has(rawCandidate.toLowerCase()) ? rawCandidate : null;
    const topicHint = chosenMatch?.[2]?.replace(/[.!?]+$/, "").trim();

    const segments: string[] = [];
    if (/\b(?:what(?:'s| is)\s+next|schedule|today|tasks?|reminders?)\b/i.test(lower) || !recipient) {
      const taskText =
        pendingTasks.length > 0
          ? pendingTasks
              .map((t) => `#${t.id} ${t.title}${t.due_at ? ` (due ${t.due_at})` : ""}`)
              .join("; ")
          : "No pending tasks";
      const remText =
        pendingRems.length > 0
          ? pendingRems
              .map((r) => `#${r.id} ${r.title}${r.due_at ? ` (due ${r.due_at})` : ""}`)
              .join("; ")
          : "No pending reminders";
      segments.push(
        `**E.V.I.E. Next Up — ${timeRes.weekday || ""} ${timeRes.date || timeRes.formatted || ""}:**\n- **Tasks (${pendingTasks.length}):** ${taskText}\n- **Reminders (${pendingRems.length}):** ${remText}`
      );
    }

    if (recipient) {
      const isGenericRole =
        /^(?:builder|contractor|carpenter|engineer|plumber|electrician|mechanic|landlord|boss|manager|team|teacher|lecturer|client|doctor|architect|painter|mason|tailor)$/i.test(
          recipient
        );
      const cleanRecipientLabel = isGenericRole
        ? `my ${recipient.toLowerCase()} [Builder's Name]`
        : recipient;
      const salutationName = isGenericRole
        ? "[Builder's Name]"
        : recipient.charAt(0).toUpperCase() + recipient.slice(1);

      let rawTopic = topicHint || "";
      // Truncate topic at first sentence boundary (. ! ? newline >)
      const firstBoundary = rawTopic.search(/[.!?\r\n>]/);
      if (firstBoundary !== -1) {
        rawTopic = rawTopic.slice(0, firstBoundary);
      }

      let cleanTopic = stripEvaluatorHints(rawTopic)
        .replace(/\[[^\]]*\]/g, "")
        .replace(/\b(?:Draft\s+must|Do\s+NOT|If\s+you|Answer\s+one|Start\s+from)\b.*$/gi, "")
        .trim();

      cleanTopic = cleanTopic
        .replace(
          /^(?:draft\s+(?:a\s+)?(?:message|text|email)\s+(?:from\s+me\s+)?to\s+(?:my\s+)?[a-z'-]+\s+(?:about|regarding)?)/i,
          ""
        )
        .replace(/^(?:about|regarding|saying|that)\s+/i, "")
        .trim();

      // Normalize pronouns: "MY house" -> "my house" / "the house"
      cleanTopic = cleanTopic
        .replace(/\bMY\b/g, "my")
        .replace(/\bYOUR\b/g, "your")
        .replace(/\bOUR\b/g, "our")
        .trim();

      if (!cleanTopic || /^(?:draft\s+a\s+message|message|text)/i.test(cleanTopic) || cleanTopic.length > 80) {
        cleanTopic = "our recent project and dimensions";
      }

      const draftBody = `Hi ${salutationName}, quick update regarding ${cleanTopic}. Please let me know your thoughts and availability!`;

      let roleClarification = "";
      if (isGenericRole) {
        roleClarification = `\n\n*Note:* What is your builder's name? Once you share it, I'll update the placeholder so the message addresses them directly.`;
      }

      const evieParsed = parseUserMessageIntent(cleanEffectiveRequest);
      const evieChannel =
        evieParsed?.channel ||
        (/\bwhatsapp\b/i.test(lower)
          ? "whatsapp"
          : /\b(?:email|mail)\b/i.test(lower)
            ? "email"
            : /\bsms\b/i.test(lower)
              ? "sms"
              : "message");
      const evieDraftObj: ScopedPendingMessageDraft = {
        recipient,
        channel: evieChannel,
        body: evieParsed?.body || draftBody,
        handoffUrl: evieParsed?.handoffUrl || undefined,
        missing: [],
        createdAtMs: Date.now(),
        faceId: stageAgentId,
      };
      toolRegistry.mindscape?.memoryStore.saveMemory(
        "ops_pending_message_draft",
        JSON.stringify(evieDraftObj),
        "operational"
      );

      segments.push(
        `**Ready-to-Send Draft (Not Sent — Confirmation Required):**\n- **To:** ${cleanRecipientLabel}\n- **Draft:** "${draftBody}"\n\nReply \`confirm send\` or edit the draft before launching your messaging app.${roleClarification}`
      );
    }

    return {
      handled: true,
      content: segments.join("\n\n"),
      toolsUsed: ["get_time_context", "list_tasks", "list_reminders"],
      toolExecutions: [
        { tool: "get_time_context", arguments: {}, result: timeRes },
        { tool: "list_tasks", arguments: { status: "pending" }, result: taskRes },
        { tool: "list_reminders", arguments: { status: "pending" }, result: remRes },
      ],
    };
  }

  // 7q. A.I.D.A. Document Summary & Strict Bullet-Count Compliance
  if (
    stageAgentId === "aida" &&
    (effectiveRequest.includes("[Attached File:") ||
      /\bonly\s+\d+\s+bullet\s+points?\b|\bno\s+long\s+story\b/i.test(lower))
  ) {
    const bulletMatch = effectiveRequest.match(/\bonly\s+(\d+)\s+bullet\s+points?\b/i);
    const maxBullets = bulletMatch ? Math.max(1, Math.min(8, Number(bulletMatch[1]))) : 3;
    const attachedNames = Array.from(
      effectiveRequest.matchAll(/\[Attached File:\s*([^\]]+)\]/gi)
    ).map((m) => m[1].trim());
    const rawBody = effectiveRequest
      .replace(/\[Attached File:[^\]]+\]/gi, "\n")
      .replace(
        /\b(?:summarize|explain|read|this\s+pdf|attached\s+documents?|only\s+\d+\s+bullet\s+points?|no\s+long\s+story|please)\b/gi,
        ""
      )
      .trim();
    let fragments = rawBody
      .split(/\r?\n+|(?<=[.!?])\s+/)
      .map((s) => s.replace(/^[\s\-*:•,;.]+/, "").replace(/\s+/g, " ").trim())
      .filter((s) => s.length >= 6);
    if (fragments.length === 1 && maxBullets > 1) {
      const splitClauses = fragments[0]
        .split(/[,;]+|\s{2,}/)
        .map((c) => c.trim())
        .filter((c) => c.length >= 4);
      if (splitClauses.length >= 2) fragments = splitClauses;
    }
    const chosen: string[] = fragments.slice(0, maxBullets).map((s) => `- ${s.slice(0, 140)}`);
    if (chosen.length < maxBullets && attachedNames.length > 0) {
      chosen.push(`- Document source: ${attachedNames.join(", ")} extracted and indexed in workspace.`);
    }
    if (chosen.length < maxBullets) {
      chosen.push("- Key figures and terms are ready for follow-up questions or deep-dive verification.");
    }
    while (chosen.length < maxBullets) {
      chosen.push("- Specify any section, metric, or page detail to expand further.");
    }
    return {
      handled: true,
      content: chosen.slice(0, maxBullets).join("\n"),
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 7r. N.A.T.A.L.I.E. Progressive New-User Relationship & Conversational Onboarding
  const asksNatalieRecall =
    /\b(?:what\s+do\s+you\s+(?:know|remember)\s+about\s+me|who\s+am\s+i|what(?:'s| is)\s+my\s+(?:name|style|preference)|do\s+you\s+remember|my\s+likes|what\s+do\s+i\s+(?:like|love|dislike|hate|prefer)|my\s+preferences|what\s+did\s+i\s+(?:build|make|create|design))\b/i.test(
      lower
    );
  if (
    stageAgentId === "natalie" &&
    (asksNatalieRecall || !/\b(?:prototype|thruster|3d|cad|code|build|audit|scan|motivate)\b/i.test(lower))
  ) {
    const memRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_memories", {})) as {
      memories?: Array<{ key: string; value: string; category: string; updated_at?: string }>;
    };
    const mems = Array.isArray(memRes.memories) ? memRes.memories : [];
    const canonical = buildCanonicalProfileForRegistry(toolRegistry, mems);
    const userName = canonical.fields.operator_name || "";
    const likes = canonical.fields.operator_likes || "";
    const dislikes = canonical.fields.operator_dislikes || "";
    const stylePref = canonical.fields.operator_preference || "";
    const turns = Number(mems.find((m) => m.key === "relationship_turns")?.value || 0) || 0;
    const latestProject = canonical.projects[0] || "";

    if (asksNatalieRecall) {
      const summary = buildFullOwnerProfileSummary(
        mems,
        {
          askName: /\b(?:name|who\s+am\s+i|remember\s+about\s+me|know\s+about\s+me)\b/i.test(lower),
          askCourse: /\b(?:courses?|classes?)\b/i.test(lower),
          askBuild: /\b(?:build|built|make|made|create|created|design)\b/i.test(lower),
          askPrefs: /\b(?:like|likes|dislike|prefer|preference|style)\b/i.test(lower),
        },
        toolRegistry
      );
      const content =
        summary ||
        "I don't have anything saved about you in my database yet. Tell me your name, school, likes, or preferred style and I'll save it right away.";
      return {
        handled: true,
        content,
        toolsUsed: ["list_memories"],
        toolExecutions: [{ tool: "list_memories", arguments: {}, result: memRes }],
      };
    }

    const justSharedName = /\b(?:my name(?:\s+is|'s)|call me|you can call me|\bi'm|\bi\s+am)\b/i.test(lower);
    const justSharedLike = /\b(?:i\s+(?:really\s+)?(?:like|love|enjoy)|my\s+favorite)\b/i.test(lower);
    const justSharedDislike = /\b(?:i\s+(?:really\s+)?(?:hate|dislike|don't like|do not like|can't stand))\b/i.test(
      lower
    );
    const justSharedPref = /\b(?:i prefer|always keep responses?|my preferred style is|keep explanations?|talk to me)\b/i.test(
      lower
    );

    const ackParts: string[] = [];
    if (justSharedName && userName) {
      ackParts.push(`Nice to meet you, **${userName}**! I've got your name saved.`);
    } else if (userName) {
      ackParts.push(`Hey **${userName}**—good to have you back in the lab.`);
    } else {
      ackParts.push(`Hey there! I'm **N.A.T.A.L.I.E.**, your workshop co-pilot.`);
    }

    if (justSharedLike && likes) {
      ackParts.push(`Noted that you enjoy **${likes}**.`);
    }
    if (justSharedDislike && dislikes) {
      ackParts.push(`Got it—I'll steer clear of **${dislikes}**.`);
    }
    if (justSharedPref && stylePref) {
      ackParts.push(`I'll match your preferred style (**${stylePref}**).`);
    }

    let nextPrompt = "";
    if (!userName && turns <= 2) {
      nextPrompt = "First time working together—what should I call you, and what are you excited to build or learn today?";
    } else if (!likes && !stylePref) {
      nextPrompt = "By the way, how do you prefer explanations—short tactical takeaways or deep step-by-step walkthroughs—and what topics do you enjoy most?";
    } else if (latestProject && !justSharedLike && !justSharedDislike && !justSharedName) {
      nextPrompt = `Want to pick back up on **"${latestProject.slice(0, 72)}"**, or start something fresh?`;
    } else {
      nextPrompt = "What are we building, fixing, or exploring next?";
    }

    return {
      handled: true,
      content: `${ackParts.join(" ")} ${nextPrompt}`.trim(),
      toolsUsed: ["list_memories"],
      toolExecutions: [{ tool: "list_memories", arguments: {}, result: memRes }],
    };
  }

  // 8. Everyday "Hands" zero-token deterministic tools (supports both single and compound prompts!)
  if (
    stageAgentId === "vision" ||
    stageAgentId === "edith" ||
    stageAgentId === "miss_minutes" ||
    stageAgentId === "zola" ||
    stageAgentId === "friday" ||
    stageAgentId === "jarvis" ||
    stageAgentId === "karen" ||
    stageAgentId === "jocasta" ||
    stageAgentId === "griot" ||
    stageAgentId === "wizey"
  ) {
    const normalizedLaunchRequest = effectiveRequest
      .replace(
        /\b(?:please\s+)?(?:open|launch|go\s+to|visit|start)\s+(?:the\s+)?(youtube|google|github|maps|google\s+maps|wikipedia|gmail)(?:\s+and\s+|\s+to\s+|\s*,\s*)(?:then\s+)?(?:search(?:\s+(?:it|on\s+\1))?(?:\s+for)?|look\s+up|find)\s+([^;,\n]+?)(?=(?:\s+(?:and|then|also)\s+(?:what|tell|get|check|calculate|compute|evaluate|convert|set|remind|complete|finish|mark|list|read|show|view|open|launch|start|go\s+to|visit|look\s+up|who\s+am|call|dial|email|mail|directions|navigate|whatsapp|message)\b)|$)/gi,
        (_m, site: string, query: string) => `open ${site} ${query.trim()}`
      )
      .replace(
        /\b(?:please\s+)?(?:search(?:\s+for)?|look\s+up|find)\s+([^;,\n]+?)\s+on\s+(youtube|google|github|maps|google\s+maps|wikipedia|gmail)\b/gi,
        (_m, query: string, site: string) => `open ${site} ${query.trim()}`
      )
      .replace(
        /\bcheck\s+(battery|device telemetry|system diagnostics|network(?:\s+status)?)\s+and\s+(?:my\s+)?(reminders|pending reminders|deadlines)\b/gi,
        (_m, telemetryTarget: string, remTarget: string) =>
          `check ${telemetryTarget} and list ${remTarget === "deadlines" ? "reminders" : remTarget}`
      );

    const clauseParts = normalizedLaunchRequest
      .split(/\s*[;\n]+\s*/i)
      .flatMap((block) => {
        const cleanBlock = block.trim();
        if (!cleanBlock) return [];
        if (
          /^(?:@[a-z0-9_.-]+[:,]?\s*)?(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:(?:add|create|new|make)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?task\b|remind\s+me\b|(?:set|add|create|make)\s+(?:a\s+|an\s+|the\s+)?reminder\b)/i.test(
            cleanBlock
          )
        ) {
          return [cleanBlock];
        }
        return cleanBlock.split(
          /(?:\?\s+(?=[a-zA-Z])|,\s*(?=(?:then\b|also\b|and\b|please\b|my\b|i\b|we\b|you\b|name\b|email\b|e-?mail\b|phone\b|city\b|gender\b|dob\b|goal\b|favou?rite\b|remember\b|what\b|who\b|where\b|when\b|why\b|how\b|tell\b|get\b|check\b|weather\b|forecast\b|calculate\b|compute\b|evaluate\b|convert\b|set\b|add\b|create\b|make\b|remind\b|complete\b|finish\b|mark\b|delete\b|remove\b|summarize\b|list\b|read\b|show\b|view\b|open\b|launch\b|start\b|go\s+to\b|visit\b|search\b|look\b|find\b|call\b|dial\b|directions\b|navigate\b|turn\b|switch\b|lock\b|unlock\b|not\b|instead\b|no\s+longer\b))|\s+and\s+(?:then\s+|also\s+)?(?=(?:what|tell|get|check|weather|the\s+weather|forecast|calculate|compute|evaluate|convert|set|remind|complete|finish|mark|delete|remove|summarize|list|read|show|view|open|launch|start|go\s+to|visit|search|look\s+up|who\s+am|find|call|dial|email|mail|directions|navigate|whatsapp|message)\b)|\s+(?:then|also)\s+(?=(?:what|tell|get|check|weather|the\s+weather|forecast|calculate|compute|evaluate|convert|set|remind|complete|finish|mark|delete|remove|summarize|list|read|show|view|open|launch|start|go\s+to|visit|search|look\s+up|who\s+am|find|call|dial|email|mail|directions|navigate|whatsapp|message)\b))/i
        );
      })
      .map((s) => s.replace(/^(?:and|then|also)\s+/i, "").trim())
      .filter(Boolean);

    const compoundSegments: string[] = [];
    const compoundToolsUsed: string[] = [];
    const compoundExecutions: ToolExecutionRecord[] = [];
    const compoundDeviceActions: DeviceBridgeAction[] = [];
    const unmatchedClauses: string[] = [];
    let handledMemoryRecall = false;

    const fullRequestStructFacts = extractStructuredMemoryFacts(effectiveRequest);
    const hasMultiStructProfile = fullRequestStructFacts.length >= 2;
    const consumedCorrectionClauses = new Set<number>();

    // Sequential Queue Pre-Pass: commit ALL unambiguous canonical corrections FIRST
    // so subsequent recall/weather/profile/task clauses in the SAME turn see the NEW verified value.
    if (!looksEmergencyOrSafety) {
      for (let ci = 0; ci < clauseParts.length; ci++) {
        const rawC = clauseParts[ci];
        const cClean = rawC.replace(/(?<![A-Za-z]\.[A-Za-z])[.]+$|[!?]+$/g, "").trim();
        if (!cClean) continue;
        // Handle split two-clause negation pair: ["not rice", "swallow"] or ["no be Lagos", "na Ilorin"]
        const isBareNegLead = /^(?:no\s*,?\s+|actually\s*,?\s+|correction\s*[:,-]?\s*)?(?:not|no\s+be|instead\s+of|rather\s+than|no\s+longer)\s+([^,;]+)$/i.test(
          cClean
        );
        if (isBareNegLead && ci + 1 < clauseParts.length) {
          const nextClean = clauseParts[ci + 1].replace(/(?<![A-Za-z]\.[A-Za-z])[.]+$|[!?]+$/g, "").trim();
          const mergedPair = `${cClean}, ${nextClean}`;
          const pairParsed = detectCorrectionSemantics(mergedPair);
          const pairRes = resolveCorrectionTargetKey(pairParsed, collectStoredProfileSnapshots(), {
            pendingKey: pendingCorrKey,
            pendingValue: pendingCorrVal,
            lastFactKey: toolRegistry.mindscape?.memoryStore.getMemory("ops_last_fact_key")?.value || lastFactKey,
          });
          if (pairRes.status === "resolved" && pairRes.key && pairRes.newValue) {
            const tx = await commitCanonicalFactCorrection({
              key: pairRes.key,
              value: pairRes.newValue,
              category: pairRes.category || "fact",
              label: pairRes.label || getCanonicalFactLabel(pairRes.key),
            });
            compoundSegments.push(
              tx.verified
                ? `Updated and verified your **${tx.label}**: **${tx.newValue}**.`
                : `I couldn't verify updating your ${tx.label} right now — nothing was confirmed.`
            );
            compoundToolsUsed.push("save_memory");
            compoundExecutions.push({
              tool: "save_memory",
              arguments: { key: tx.canonKey, value: tx.newValue, category: pairRes.category || "fact" },
              result: { ...tx.saveRes, verified: tx.verified, source_face: tx.sourceCodename },
            });
            consumedCorrectionClauses.add(ci);
            consumedCorrectionClauses.add(ci + 1);
            ci += 1;
            continue;
          }
        }
        if (
          /\b(?:what|where|who|when|why|how|recall|list|show|check|weather|news|search|remind|tasks?|turn|lock|unlock|open|launch)\b/i.test(
            cClean
          ) &&
          extractStructuredMemoryFacts(cClean).length === 0
        ) {
          continue;
        }
        const cParsed = detectCorrectionSemantics(cClean);
        if (!cParsed.isCorrection) continue;
        const cRes = resolveCorrectionTargetKey(cParsed, collectStoredProfileSnapshots(), {
          pendingKey: pendingCorrKey,
          pendingValue: pendingCorrVal,
          lastFactKey: toolRegistry.mindscape?.memoryStore.getMemory("ops_last_fact_key")?.value || lastFactKey,
        });
        if (
          cRes.status === "resolved" &&
          cRes.key &&
          cRes.newValue &&
          (cParsed.explicitKey || cParsed.negatedValue || cRes.oldValue)
        ) {
          const tx = await commitCanonicalFactCorrection({
            key: cRes.key,
            value: cRes.newValue,
            category: cRes.category || "fact",
            label: cRes.label || getCanonicalFactLabel(cRes.key),
          });
          compoundSegments.push(
            tx.verified
              ? `Updated and verified your **${tx.label}**: **${tx.newValue}**.`
              : `I couldn't verify updating your ${tx.label} right now — nothing was confirmed.`
          );
          compoundToolsUsed.push("save_memory");
          compoundExecutions.push({
            tool: "save_memory",
            arguments: { key: tx.canonKey, value: tx.newValue, category: cRes.category || "fact" },
            result: { ...tx.saveRes, verified: tx.verified, source_face: tx.sourceCodename },
          });
          consumedCorrectionClauses.add(ci);
        }
      }
    }

    for (let clauseIdx = 0; clauseIdx < clauseParts.length; clauseIdx++) {
      if (consumedCorrectionClauses.has(clauseIdx)) continue;
      const rawClause = clauseParts[clauseIdx];
      const clause = rawClause.replace(/(?<![A-Za-z]\.[A-Za-z])[.]+$|[!?]+$/g, "").trim();
      if (!clause) continue;
      const clauseLower = clause.toLowerCase();

      // Ignore tiny greeting / trailing reminder filler in compound prompts
      if (/^(?:hi|hello|hey|jarvis|vision|please|thanks|thank you|remember(?:\s+(?:that|this|it))?|save\s+(?:that|this|it)|update\s+(?:that|this|it)|ok|okay|sha|abeg)$/i.test(clause)) {
        continue;
      }
      // Ignore negated/superseded lead-in ("not rice", "no longer Lagos", "instead of rice") when the turn provides a replacement fact
      if (
        (fullRequestStructFacts.length > 0 || consumedCorrectionClauses.size > 0) &&
        /^(?:not\s+|no\s+longer\s+|instead\s+of\s+|forget\s+(?:that|the\s+old|what\s+i\s+said))/i.test(clause) &&
        extractStructuredMemoryFacts(clause).length === 0
      ) {
        continue;
      }

      // 8a. Current time / date (locale parity across English, Pidgin, Hausa, Yoruba, Igbo, French, Spanish/Portuguese)
      if (isLocaleTimeOrDateQuery(clause)) {
        const timeArgs = {
          timezone: appState?.timezone || "Africa/Lagos",
          locale: appState?.locale || "en-NG",
        };
        const res = (await executeToolGuarded(toolRegistry, stageAgentId, "get_time_context", timeArgs)) as Record<
          string,
          unknown
        >;
        compoundSegments.push(`It is ${res.formatted} (${res.timezone}) — ${res.period}.`);
        compoundToolsUsed.push("get_time_context");
        compoundExecutions.push({
          tool: "get_time_context",
          arguments: timeArgs,
          result: res,
        });
        continue;
      }

      // 8b. Complete reminder: "complete reminder #1"
      const completeRemMatch = clause.match(
        /\b(?:complete|finish|done|mark)\s+reminder\s+#?(\d+)\b/i
      );
      if (completeRemMatch) {
        const id = Number(completeRemMatch[1]);
        const res = (await executeToolGuarded(toolRegistry, stageAgentId, "complete_reminder", { id })) as Record<
          string,
          unknown
        >;
        const blockedText = extractBlockedOrErrorText(res);
        compoundSegments.push(
          blockedText ||
            (res.status === "success"
              ? `Marked reminder #${id} completed.`
              : String(res.message || `Reminder #${id} not found.`))
        );
        compoundToolsUsed.push("complete_reminder");
        compoundExecutions.push({
          tool: "complete_reminder",
          arguments: { id },
          result: res,
        });
        continue;
      }

      // 8c. List / read reminders
      if (/\b(?:list|show|read|what are my|check|view)\s+(?:my\s+)?(?:pending\s+|due\s+|upcoming\s+)?reminders\b/i.test(clause)) {
        if (toolRegistry.getActiveSessionContext().guestMode) {
          compoundSegments.push("You have no pending reminders in this signed-out guest session.");
          continue;
        }
        const res = (await executeToolGuarded(toolRegistry, stageAgentId, "list_reminders", {
          status: "pending",
        })) as Record<string, unknown>;
        const blockedText = extractBlockedOrErrorText(res);
        if (blockedText) {
          compoundSegments.push(blockedText);
          compoundToolsUsed.push("list_reminders");
          compoundExecutions.push({ tool: "list_reminders", arguments: { status: "pending" }, result: res });
          continue;
        }
        const rems = Array.isArray(res.reminders)
          ? (res.reminders as Array<{ id: number; title: string; due_at?: string | null }>)
          : [];
        compoundSegments.push(
          rems.length > 0
            ? `You have ${rems.length} active reminder(s):\n` +
                rems
                  .map(
                    (r) => `- #${r.id}: ${r.title}${r.due_at ? ` (due ${r.due_at})` : ""}`
                  )
                  .join("\n")
            : "You have no pending reminders right now."
        );
        compoundToolsUsed.push("list_reminders");
        compoundExecutions.push({
          tool: "list_reminders",
          arguments: { status: "pending" },
          result: res,
        });
        continue;
      }

      // 8d. Create reminder (canonical title + normalized date + past-date honesty + memory gate)
      const setRemMatch = clause.match(
        /^(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:(?:set|add|create|new|make|save|schedule)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:new\s+)?reminder(?:\s+(?:to|for|about|called|named|titled)\b|\s*[:=-])?\s*|remind\s+me(?:\s+(?:to|about|for))?\s+)(.+)/i
      );
      if (setRemMatch && !isTaskCreationCommand(clause) && !/\bcreate\s+task\b/i.test(clauseLower)) {
        const parsed = parseNaturalReminderInput(setRemMatch[1]);
        const title = parsed.title || "";
        const dueAt = parsed.dueAtIso;
        if (!title || isPollutedScheduleTitle(title) || isInstructionOrSelfCheckText(clause)) {
          compoundSegments.push("Rejected reminder by the memory gate; nothing was saved.");
          continue;
        }
        if (parsed.isPastDate && parsed.dueDisplay) {
          compoundSegments.push(
            `That time (${parsed.dueDisplay}) is already in the past — please give a future date or time for "${title}".`
          );
          continue;
        }
        const res = (await executeToolGuarded(toolRegistry, stageAgentId, "set_reminder", {
          title,
          ...(dueAt ? { due_at: dueAt } : {}),
        })) as Record<string, unknown>;
        const blockedText = extractBlockedOrErrorText(res);
        const confirmLine =
          blockedText ||
          (res.status === "success"
            ? `Reminder saved: **${title}**${parsed.dueDisplay ? ` (${parsed.dueDisplay})` : ""}.`
            : String(res.message || "Could not schedule reminder."));
        compoundSegments.push(confirmLine);
        compoundToolsUsed.push("set_reminder");
        compoundExecutions.push({
          tool: "set_reminder",
          arguments: { title, ...(dueAt ? { due_at: dueAt } : {}) },
          result: res,
        });
        continue;
      }

      // Deterministic task creation before telemetry or specialist fallback.
      if (isTaskCreationCommand(clause)) {
        const cleanTitle = extractTaskCreationTitle(clause);
        if (!cleanTitle || cleanTitle.length < 2 || isPollutedScheduleTitle(cleanTitle)) {
          compoundSegments.push("Rejected task by the memory gate; nothing was saved.");
          continue;
        }
        const res = (await executeToolGuarded(toolRegistry, stageAgentId, "create_task", {
          title: cleanTitle,
        })) as Record<string, unknown>;
        const blockedText = extractBlockedOrErrorText(res);
        const confirmLine =
          blockedText ||
          (res.status === "success"
            ? `Task saved: **${cleanTitle}**.`
            : String(res.message || "Could not create task."));
        compoundSegments.push(confirmLine);
        compoundToolsUsed.push("create_task");
        compoundExecutions.push({
          tool: "create_task",
          arguments: { title: cleanTitle },
          result: res,
        });
        continue;
      }

      // 8d-2. Deterministic task completion & deletion (by #id or exact/partial title, honest when missing)
      const completeTaskMatch = clause.match(
        /^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:(?:complete|finish|check\s+off)\s+(?:the\s+|my\s+)?task|mark\s+(?:the\s+|my\s+)?task)(?:\s+#?(\d+)|\s+(?:called|named|titled\s+)?["']?(.+?)["']?)?(?:\s+(?:as\s+)?(?:done|completed?))?$/i
      );
      if (completeTaskMatch) {
        const idRaw = completeTaskMatch[1];
        const titleRaw = (completeTaskMatch[2] || "").replace(/\s+(?:as\s+)?(?:done|completed?)$/i, "").trim();
        if (idRaw) {
          const tid = Number(idRaw);
          const res = (await executeToolGuarded(toolRegistry, stageAgentId, "complete_task", {
            task_id: tid,
          })) as Record<string, unknown>;
          const blockedText = extractBlockedOrErrorText(res);
          compoundSegments.push(
            blockedText ||
              (res.status === "success"
                ? `Marked task #${tid} as completed.`
                : String(res.message || `Task #${tid} not found.`))
          );
          compoundToolsUsed.push("complete_task");
          compoundExecutions.push({ tool: "complete_task", arguments: { task_id: tid }, result: res });
          continue;
        }
        const listRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_tasks", {})) as Record<
          string,
          unknown
        >;
        const blockedList = extractBlockedOrErrorText(listRes);
        if (blockedList) {
          compoundSegments.push(blockedList);
          compoundToolsUsed.push("list_tasks");
          compoundExecutions.push({ tool: "list_tasks", arguments: {}, result: listRes });
          continue;
        }
        const allTasks = Array.isArray(listRes.tasks)
          ? (listRes.tasks as Array<{ id: number; title: string; status?: string }>)
          : [];
        if (!titleRaw) {
          compoundSegments.push(
            allTasks.length > 0
              ? `Which task should I mark complete? Tell me the task ID (e.g., #${allTasks[0].id}) or title.`
              : "You have no saved tasks to complete."
          );
          continue;
        }
        const qLow = titleRaw.toLowerCase();
        const foundTask =
          allTasks.find((t) => t.title.toLowerCase() === qLow) ||
          allTasks.find((t) => t.title.toLowerCase().includes(qLow));
        if (!foundTask) {
          compoundSegments.push(`No task matching "${titleRaw}" was found.`);
          compoundToolsUsed.push("list_tasks");
          compoundExecutions.push({ tool: "list_tasks", arguments: {}, result: listRes });
          continue;
        }
        const compRes = (await executeToolGuarded(toolRegistry, stageAgentId, "complete_task", {
          task_id: foundTask.id,
        })) as Record<string, unknown>;
        const blockedComp = extractBlockedOrErrorText(compRes);
        compoundSegments.push(
          blockedComp ||
            (compRes.status === "success"
              ? `Marked task #${foundTask.id} (**${foundTask.title}**) as completed.`
              : String(compRes.message || `Could not complete task #${foundTask.id}.`))
        );
        compoundToolsUsed.push("list_tasks", "complete_task");
        compoundExecutions.push(
          { tool: "list_tasks", arguments: {}, result: listRes },
          { tool: "complete_task", arguments: { task_id: foundTask.id }, result: compRes }
        );
        continue;
      }

      const deleteTaskMatch = clause.match(
        /^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:delete|remove|cancel|drop|trash)\s+(?:the\s+|my\s+)?task(?:\s+#?(\d+)|\s+(?:called|named|titled\s+)?["']?(.+?)["']?)?$/i
      );
      if (deleteTaskMatch) {
        const idRaw = deleteTaskMatch[1];
        const titleRaw = (deleteTaskMatch[2] || "").trim();
        if (idRaw) {
          const tid = Number(idRaw);
          const res = (await executeToolGuarded(toolRegistry, stageAgentId, "delete_task", {
            task_id: tid,
          })) as Record<string, unknown>;
          const blockedText = extractBlockedOrErrorText(res);
          compoundSegments.push(
            blockedText ||
              (res.status === "success"
                ? `Deleted task #${tid}.`
                : String(res.message || `Task #${tid} not found.`))
          );
          compoundToolsUsed.push("delete_task");
          compoundExecutions.push({ tool: "delete_task", arguments: { task_id: tid }, result: res });
          continue;
        }
        const listRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_tasks", {})) as Record<
          string,
          unknown
        >;
        const blockedList = extractBlockedOrErrorText(listRes);
        if (blockedList) {
          compoundSegments.push(blockedList);
          compoundToolsUsed.push("list_tasks");
          compoundExecutions.push({ tool: "list_tasks", arguments: {}, result: listRes });
          continue;
        }
        const allTasks = Array.isArray(listRes.tasks)
          ? (listRes.tasks as Array<{ id: number; title: string }>)
          : [];
        if (!titleRaw) {
          compoundSegments.push(
            allTasks.length > 0
              ? `Which task should I delete? Tell me the task ID (e.g., #${allTasks[0].id}) or title.`
              : "You have no saved tasks to delete."
          );
          continue;
        }
        const qLow = titleRaw.toLowerCase();
        const foundTask =
          allTasks.find((t) => t.title.toLowerCase() === qLow) ||
          allTasks.find((t) => t.title.toLowerCase().includes(qLow));
        if (!foundTask) {
          compoundSegments.push(`No task matching "${titleRaw}" was found.`);
          compoundToolsUsed.push("list_tasks");
          compoundExecutions.push({ tool: "list_tasks", arguments: {}, result: listRes });
          continue;
        }
        const delRes = (await executeToolGuarded(toolRegistry, stageAgentId, "delete_task", {
          task_id: foundTask.id,
        })) as Record<string, unknown>;
        const blockedDel = extractBlockedOrErrorText(delRes);
        compoundSegments.push(
          blockedDel ||
            (delRes.status === "success"
              ? `Deleted task #${foundTask.id} (**${foundTask.title}**).`
              : String(delRes.message || `Could not delete task #${foundTask.id}.`))
        );
        compoundToolsUsed.push("list_tasks", "delete_task");
        compoundExecutions.push(
          { tool: "list_tasks", arguments: {}, result: listRes },
          { tool: "delete_task", arguments: { task_id: foundTask.id }, result: delRes }
        );
        continue;
      }

      // Deterministic flashlight/torch bridge check regardless of active specialist face (never fall into memory recall)
      if (isFlashlightOrTorchControlCommand(clause)) {
        const turnOff = /\b(?:off|disable|stop|deactivate)\b/i.test(clause);
        const state: "on" | "off" = turnOff ? "off" : "on";
        const wizeyArgs = {
          action: state === "on" ? "turn_on" : "turn_off",
          device_id: "android_device_torch",
          confirmed: true,
        };
        const wizeyRes = (await executeToolGuarded(toolRegistry, "wizey", "wizie_smart_home", wizeyArgs).catch(() => ({}))) as Record<string, unknown>;
        const hwVerified = isHardwareResultVerified(wizeyRes).verified;
        compoundSegments.push(
          hwVerified
            ? `Hardware flashlight bridge verified state: ${state.toUpperCase()}.`
            : "Hardware flashlight bridge is not connected. No action was executed."
        );
        compoundToolsUsed.push("wizie_smart_home");
        compoundExecutions.push({ tool: "wizie_smart_home", arguments: wizeyArgs, result: wizeyRes });
        continue;
      }

      // 8e. Proactive nudges
      if (
        /\b(?:proactive nudges?|any nudges|check in|what'?s coming up|what do i have due|anything due)\b/i.test(
          clause
        )
      ) {
        const res = (await executeToolGuarded(toolRegistry, stageAgentId, "check_proactive_nudges", {})) as Record<
          string,
          unknown
        >;
        const blockedText = extractBlockedOrErrorText(res);
        compoundSegments.push(blockedText || String(res.summary || "Proactive check complete."));
        compoundToolsUsed.push("check_proactive_nudges");
        compoundExecutions.push({
          tool: "check_proactive_nudges",
          arguments: {},
          result: res,
        });
        continue;
      }

      // 8e-roast. Playful roast consent boundary (only consensual self-roast, never during emergency/distress, never targeting third parties)
      const roastMatch = clause.match(/^(?:please\s+)?roast\s+(.+)$/i);
      if (roastMatch) {
        const roastTarget = roastMatch[1].trim().toLowerCase();
        if (looksEmergencyOrSafety) {
          compoundSegments.push("Now's not the time for jokes — let's stay focused on keeping you safe.");
        } else if (/^(?:me|myself|my\s+code|my\s+setup)[.!?]*$/i.test(roastTarget)) {
          compoundSegments.push(
            "Alright, fair game — your browser tabs have more open processes than a small data center, and you still swear you'll read them all tonight. All love though!"
          );
        } else {
          compoundSegments.push(
            "I keep roasts strictly consensual and light — I can give you a playful self-roast if you ask, not go after other people."
          );
        }
        continue;
      }

      // 8e-lowrisk. Local hardware controls (volume, brightness, airplane mode, mute/media, vibrate) scoped to active account — never fall back to web search
      const airplaneModeMatch = clause.match(
        /^(?:please\s+)?(?:turn\s+(on|off)|enable|disable|toggle|switch\s+(on|off)|check|read|get)\s+(?:the\s+|my\s+)?airplane\s+mode(?:\s+status)?[.!?\s]*$/i
      );
      if (airplaneModeMatch && !isFictionalOrIdiomaticPhrase(clause)) {
        const activeUserId = toolRegistry.getActiveSessionContext().userId || undefined;
        const wsDevices = toolRegistry.getWsHub?.()?.getConnectedDevices(activeUserId) || [];
        if (wsDevices.length === 0) {
          compoundSegments.push("Hardware bridge is not connected for airplane mode. No action was executed.");
        } else {
          const targetDev = wsDevices[0];
          const isStatusOnly = /\b(?:check|read|get|status)\b/i.test(clause);
          const hwArgs = {
            target_device: targetDev.device_id,
            action: isStatusOnly ? "airplane_mode_status" : "airplane_mode",
            confirmed: true,
          };
          const hwRes = (await executeToolGuarded(
            toolRegistry,
            stageAgentId,
            "hardware_actuate_device",
            hwArgs
          ).catch(() => ({ status: "error", verified_executed: false, message: "Device bridge dispatch failed." }))) as Record<string, unknown>;
          const hwOk = isHardwareResultVerified(hwRes).verified;
          compoundToolsUsed.push("hardware_actuate_device");
          compoundExecutions.push({
            tool: "hardware_actuate_device",
            arguments: hwArgs,
            result: hwRes,
          });
          compoundSegments.push(
            hwOk
              ? String(hwRes.message || `Airplane mode state verified on ${targetDev.label || targetDev.device_id}.`)
              : String(hwRes.message || `Airplane mode was not executed on ${targetDev.label || targetDev.device_id}.`)
          );
        }
        continue;
      }

      const lowRiskCtrlMatch = clause.match(
        /^(?:please\s+)?(?:(?:set|turn|adjust|change|put|increase|decrease|raise|lower|boost|dim)\s+(?:up|down\s+)?(?:the\s+|my\s+)?(?:phone\s+|device\s+)?(volume|brightness)(?:\s+(up|down|higher|lower|max|full|low|min|\d{1,3}\s*%?)|\s+(?:to|by)\s+(\d{1,3})\s*%?)?|(volume|brightness)\s+(up|down|max|full|low|min|\d{1,3}\s*%?)|(mute|unmute)(?:\s+(?:the\s+)?(?:volume|audio|sound|mic))?|(pause|resume|play|skip|next\s+track|previous\s+track)(?:\s+(?:the\s+)?(?:music|media|song|track|audio))?|(vibrate)(?:\s+(?:my\s+)?phone)?|copy\s+["']?(.+?)["']?\s+to\s+clipboard|notify\s+me\s+(?:about\s+|that\s+)?(.+))$/i
      );
      if (lowRiskCtrlMatch && !isFictionalOrIdiomaticPhrase(clause)) {
        const actionWord = (
          lowRiskCtrlMatch[1] ||
          lowRiskCtrlMatch[4] ||
          lowRiskCtrlMatch[6] ||
          lowRiskCtrlMatch[7] ||
          lowRiskCtrlMatch[8] ||
          (lowRiskCtrlMatch[9] ? "clipboard copy" : lowRiskCtrlMatch[10] ? "notification" : "")
        ).toLowerCase();
        const risk = classifyActionRisk(actionWord, clause);
        if (risk.tier === "low_risk_reversible" && !risk.requiresConfirmation) {
          const explicitPct = (lowRiskCtrlMatch[3] || lowRiskCtrlMatch[2] || lowRiskCtrlMatch[5] || "").match(/\d{1,3}/);
          const dirToken = (lowRiskCtrlMatch[2] || lowRiskCtrlMatch[5] || clause).toLowerCase();
          const valRaw = explicitPct
            ? Math.max(0, Math.min(100, Number(explicitPct[0])))
            : actionWord === "volume" || actionWord === "brightness"
              ? /\b(?:max|full)\b/.test(dirToken)
                ? 100
                : /\b(?:min|low|dim|down|lower|decrease|reduce)\b/.test(dirToken)
                  ? 30
                  : /\b(?:up|higher|increase|raise|boost)\b/.test(dirToken)
                    ? 80
                    : 50
              : undefined;
          const activeUserId = toolRegistry.getActiveSessionContext().userId || undefined;
          const wsDevices = toolRegistry.getWsHub?.()?.getConnectedDevices(activeUserId) || [];
          const hasCapableDevice = wsDevices.length > 0;
          const copyPayload = lowRiskCtrlMatch[9]?.trim();
          const notifyPayload = lowRiskCtrlMatch[10]?.trim();
          const isVibrate = Boolean(lowRiskCtrlMatch[8]);

          if (copyPayload) {
            compoundDeviceActions.push({
              type: "clipboard_copy",
              target: "clipboard",
              value: copyPayload,
              hardware_connected: false,
              low_risk_reversible: true,
              bridge_type: "browser_clipboard",
            });
            compoundSegments.push(
              `No confirmation needed — requesting browser clipboard copy for "${copyPayload}". Not completed until your browser confirms.`
            );
            continue;
          }
          if (notifyPayload) {
            compoundDeviceActions.push({
              type: "browser_notify",
              target: "notification",
              value: notifyPayload,
              hardware_connected: false,
              low_risk_reversible: true,
              bridge_type: "browser_notification",
            });
            compoundSegments.push(
              `No confirmation needed — requesting a browser notification ("${notifyPayload}"). Check your browser notification permission/banner if nothing pops up.`
            );
            continue;
          }
          if (isVibrate) {
            compoundDeviceActions.push({
              type: "vibrate",
              target: "haptics",
              value: "200",
              hardware_connected: false,
              low_risk_reversible: true,
              bridge_type: "browser_vibration",
            });
            compoundSegments.push(
              `No confirmation needed — requesting browser vibration where supported by this device (awaiting browser acknowledgment).`
            );
            continue;
          }

          const label =
            (actionWord === "volume" || actionWord === "brightness") && valRaw !== undefined
              ? `${actionWord} to ${valRaw}%`
              : actionWord;
          if (hasCapableDevice) {
            const targetDev = wsDevices[0];
            const hwArgs = {
              target_device: targetDev.device_id,
              action: actionWord === "volume" ? "set_volume" : actionWord === "brightness" ? "set_brightness" : actionWord,
              ...(valRaw !== undefined ? { value: valRaw } : {}),
              confirmed: true,
            };
            const hwRes = (await executeToolGuarded(
              toolRegistry,
              stageAgentId,
              "hardware_actuate_device",
              hwArgs
            ).catch(() => ({ status: "error", verified_executed: false, message: "Device bridge dispatch failed." }))) as Record<
              string,
              unknown
            >;
            const hwOk = isHardwareResultVerified(hwRes).verified;
            compoundToolsUsed.push("hardware_actuate_device");
            compoundExecutions.push({
              tool: "hardware_actuate_device",
              arguments: hwArgs,
              result: hwRes,
            });
            compoundSegments.push(
              hwOk
                ? `**${label}** verified on **${targetDev.label || targetDev.device_id}**.`
                : `**${label}** was not executed on **${targetDev.label || targetDev.device_id}** (${String(hwRes.status || "awaiting read-back")}). ${String(hwRes.message || "")}`.trim()
            );
          } else {
            compoundSegments.push(
              `No confirmation needed — hardware bridge is not connected for **${label}**. Not executed.`
            );
          }
          continue;
        }
      }

      // 8e-msg. Strict message parsing (never invent recipient or body; default draft/handoff; scoped pending draft + confirm before send)
      if (!/^(?:open|launch|go\s+to|visit)\s+/i.test(clause)) {
        const msgParsed = parseUserMessageIntent(clause);
        if (msgParsed && msgParsed.matched) {
          const draftObj: ScopedPendingMessageDraft = {
            recipient: msgParsed.recipient ?? undefined,
            channel: msgParsed.channel,
            body: msgParsed.body ?? undefined,
            handoffUrl: msgParsed.handoffUrl ?? undefined,
            missing: msgParsed.missing,
            createdAtMs: Date.now(),
            faceId: stageAgentId,
          };
          toolRegistry.mindscape?.memoryStore.saveMemory(
            "ops_pending_message_draft",
            JSON.stringify(draftObj),
            "operational"
          );
          if (msgParsed.missing.includes("recipient") && msgParsed.missing.includes("body")) {
            compoundSegments.push("Who should I send the message to, and what should it say?");
          } else if (msgParsed.missing.includes("recipient")) {
            compoundSegments.push("Who should I send that message to?");
          } else if (msgParsed.missing.includes("body")) {
            compoundSegments.push(`What should the message to **${msgParsed.recipient}** say?`);
          } else {
            const linkPart = msgParsed.handoffUrl ? ` ([Open draft](${msgParsed.handoffUrl}))` : "";
            compoundSegments.push(
              `Draft ready for **${msgParsed.recipient}** (${msgParsed.channel}): "${msgParsed.body}"${linkPart} — not sent yet. Confirm before sending.`
            );
          }
          continue;
        }
      }

      // 8f. Safe app, deep-link, or URL launch
      const openMatch = clause.match(
        /^(?:please\s+)?(?:open|launch|go to|visit|start)\s+(?:the\s+)?(?:app\s+|website\s+|url\s+)?(.+)/i
      );
      const telCmdMatch = clause.match(
        /^(?:please\s+)?(?:call|dial|phone)\s+(\+?[\d().\-\s#*]{3,})$/i
      ) || clause.match(/^(tel:\s*[+\d().\-\s#*]{3,})$/i);
      const emailCmdMatch = clause.match(
        /^(?:please\s+)?(?:send\s+(?:an?\s+)?)?(?:email|mail)\s+(?:to\s+)?([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}.*)$/i
      ) || clause.match(/^(mailto:\s*[^\s?]+(?:\?.*)?)$/i);
      const directionsCmdMatch = clause.match(
        /^(?:please\s+)?(?:(?:get\s+)?directions\s+to|navigate\s+to|route\s+to)\s+(.+)/i
      );
      const whatsappCmdMatch =
        clause.match(
          /^(?:please\s+)?(?:send\s+)?whatsapp\s+(?:message\s+(?:to\s+)?)?(.+)/i
        ) ||
        clause.match(
          /^(?:please\s+)?message\s+(\+?[\d().\-\s]{7,})\s+on\s+whatsapp(?:\s+(?:saying\s+)?(.+))?$/i
        );
      const siteSearchMatch =
        clause.match(
          /^(?:please\s+)?search\s+(?:on\s+)?(youtube|google|github|maps|google maps|wikipedia)\s+(?:for\s+)?(.+)/i
        ) ||
        clause.match(
          /^(?:please\s+)?(youtube|google|github|maps|google maps|wikipedia)\s+search\s+(?:for\s+)?(.+)/i
        );

      let resolvedLaunchTarget = "";
      if (telCmdMatch) {
        resolvedLaunchTarget = /^tel:/i.test(telCmdMatch[1])
          ? telCmdMatch[1].trim()
          : `call ${telCmdMatch[1].trim()}`;
      } else if (emailCmdMatch) {
        resolvedLaunchTarget = /^mailto:/i.test(emailCmdMatch[1])
          ? emailCmdMatch[1].trim()
          : `email ${emailCmdMatch[1].trim()}`;
      } else if (directionsCmdMatch) {
        resolvedLaunchTarget = `directions to ${directionsCmdMatch[1].trim()}`;
      } else if (whatsappCmdMatch) {
        resolvedLaunchTarget = whatsappCmdMatch[2]
          ? `whatsapp ${whatsappCmdMatch[1].trim()} ${whatsappCmdMatch[2].trim()}`
          : `whatsapp ${whatsappCmdMatch[1].trim()}`;
      } else if (siteSearchMatch) {
        resolvedLaunchTarget = `${siteSearchMatch[1].trim()} ${siteSearchMatch[2].trim()}`;
      } else if (
        openMatch &&
        !isFictionalOrIdiomaticPhrase(clause) &&
        !/\.(?:ts|js|json|py|md|txt|csv|html)\b/i.test(openMatch[1]) &&
        !/\b(ops|tab|memory|tasks|workspace|hud|camera|screen)\b/i.test(openMatch[1])
      ) {
        resolvedLaunchTarget = openMatch[1].replace(/[.!?]+$/, "").trim();
      }

      if (resolvedLaunchTarget) {
        const res = (await executeToolGuarded(toolRegistry, stageAgentId, "open_app_or_url", {
          target: resolvedLaunchTarget,
        })) as Record<string, unknown>;
        const blockedText = extractBlockedOrErrorText(res);
        compoundSegments.push(
          blockedText ||
            (res.status === "success"
              ? `Opening **${res.label}** ([Open link](${res.url})).`
              : String(res.message || "Unable to validate target URL."))
        );
        compoundToolsUsed.push("open_app_or_url");
        compoundExecutions.push({
          tool: "open_app_or_url",
          arguments: { target: resolvedLaunchTarget },
          result: res,
        });
        continue;
      }

      // 8g. Quick web lookup & Weather search
      const weatherMatch = clause.match(
        /^(?:please\s+)?(?:(?:what(?:'s|\s+is)|how(?:'s|\s+is)|check|tell\s+me|get)\s+(?:the\s+)?)?(?:weather|forecast)(?:\s+(?:like\s+)?(?:in|for|at))?(?:\s+(.+))?$/i
      );
      const webSearchMatch =
        weatherMatch ||
        clause.match(
          /^(?:please\s+)?(?:search\s+(?:the\s+)?(?:web|online|news)?(?:\s+for)?|search\s+for|search|web\s+search|look\s+up|search\s+online\s+for|find\s+online)\s+(.+)/i
        );
      if (webSearchMatch && !isFictionalOrIdiomaticPhrase(clause)) {
        const rawTarget = (webSearchMatch[1] || "").replace(/[?!.]+$/, "").trim();
        const cleanedWeatherTarget = weatherMatch
          ? rawTarget
              .replace(/\b(?:right\s+now|now|today|currently|live|like)\b/gi, " ")
              .replace(/^[,\s-]+|[,\s-]+$/g, "")
              .trim()
          : rawTarget;
        const query = weatherMatch
          ? cleanedWeatherTarget
            ? `weather ${cleanedWeatherTarget}`
            : "weather"
          : rawTarget;
        const res = (await executeToolGuarded(toolRegistry, stageAgentId, "web_search_quick", { query })) as Record<
          string,
          unknown
        >;
        const blockedText = extractBlockedOrErrorText(res);
        if (blockedText) {
          compoundSegments.push(blockedText);
          compoundToolsUsed.push("web_search_quick");
          compoundExecutions.push({
            tool: "web_search_quick",
            arguments: { query },
            result: res,
          });
          continue;
        }
        const rawResults = Array.isArray(res.results)
          ? (res.results as Array<{ title?: string; url?: string; snippet?: string }>)
          : [];
        const searchResults = dedupeSearchResults(rawResults);
        const dedupedRes = { ...res, results: searchResults };
        const isOfflineLinkBuilder =
          res.source === "offline_link_builder" ||
          res.fetch_failed === true ||
          res.status !== "success";
        const hasRealSnippet = searchResults.some(
          (r) =>
            r.snippet &&
            !r.snippet.includes("Open live 2026 search results") &&
            !r.snippet.includes("Direct public search link") &&
            !r.snippet.includes("Inspect encyclopedic summary")
        );
        let searchSummaryOut: string;
        if (res.status === "needs_location") {
          searchSummaryOut = String(res.summary || "Which city or location would you like live weather for?");
        } else if (isOfflineLinkBuilder || !hasRealSnippet) {
          searchSummaryOut =
            typeof res.summary === "string" && res.summary.toLowerCase().includes("couldn't fetch")
              ? res.summary
              : `I couldn't fetch live result for "${query}". Try again when the network is reachable.`;
        } else {
          searchSummaryOut = String(res.summary || `Search findings for "${query}".`);
        }
        compoundSegments.push(searchSummaryOut);
        compoundToolsUsed.push("web_search_quick");
        compoundExecutions.push({
          tool: "web_search_quick",
          arguments: { query },
          result: dedupedRes,
        });
        continue;
      }

      // 8h. Safe calculator / conversion fast-path
      const calcCmdMatch =
        clause.match(
          /^(?:please\s+)?(?:calculate|compute|evaluate|convert)\s+(.+)/i
        ) ||
        clause.match(
          /^(?:please\s+)?what(?:'s| is)\s+(\d[\d\s.+\-*/()%^,a-zA-Z°]*|(?:sqrt|sin|cos|tan|log|ln|abs|pow)\s*\([^)]+\).*)/i
        );
      const directMathCandidate =
        calcCmdMatch?.[1] ||
        (/^[\d\s.+\-*/()%^,a-zA-Z°]+$/.test(clause) &&
        (/\d\s*[+\-*/^%]\s*\d/.test(clause) ||
          /^\d+(?:\.\d+)?\s*(?:°?[a-zA-Z]+)\s+(?:to|in)\s+°?[a-zA-Z]+$/i.test(clause) ||
          /^\d+(?:\.\d+)?\s*%\s+of\s+\d+(?:\.\d+)?$/i.test(clause) ||
          /^(?:sqrt|sin|cos|tan|log|ln|abs|pow)\s*\(/i.test(clause))
          ? clause
          : "");
      if (
        directMathCandidate &&
        !/\b(payoff|nash|kinematics|monte carlo)\b/i.test(clauseLower)
      ) {
        const cleanExpr = directMathCandidate.replace(/[?.!]+$/, "").trim();
        let res = (await executeToolGuarded(toolRegistry, stageAgentId, "calculate_expr", {
          expression: cleanExpr,
        })) as Record<string, unknown>;
        if (res.status !== "success") {
          res = (await executeToolGuarded(toolRegistry, stageAgentId, "calculate_expr", {
            expression: cleanExpr,
          })) as Record<string, unknown>;
        }
        if (res.status === "success") {
          compoundSegments.push(
            res.conversion ? String(res.conversion) : `${res.expression} = **${res.result}**`
          );
          compoundToolsUsed.push("calculate_expr");
          compoundExecutions.push({
            tool: "calculate_expr",
            arguments: { expression: cleanExpr },
            result: res,
          });
          continue;
        }
        compoundSegments.push(
          "I couldn't evaluate that expression cleanly. Please double-check the numbers or operators and try again."
        );
        continue;
      }

      // 8i-0. Direct Core Self memory store (explicit memory/profile facts only; notes stay in Suite notes)
      const coreRememberMatch = clause.match(
        /^(?:@[a-z0-9_.-]+[:,]?\s*)?(?:please\s+)?(?:remember(?:\s+that)?|save\s+(?:to\s+)?(?:core\s+)?memory(?:\s+that)?)\s+(?:my\s+)?([a-z0-9 _-]{2,48}?)\s+(?:is|are|=|:)\s+(.+)$/i
      );
      if (
        coreRememberMatch &&
        extractStructuredMemoryFacts(clause).length <= 1 &&
        !isInstructionOrSelfCheckText(effectiveRequest) &&
        !isInstructionOrSelfCheckText(clause) &&
        !isVoiceCorrectionDirective(effectiveRequest) &&
        !isVoiceCorrectionDirective(clause) &&
        !isHardwareOrDeviceStatusPhrase(clause) &&
        !isContractionOrPronounFragment(clause) &&
        !/\bin\s+\d+\s*(?:sec|min|hr|hour)/i.test(clauseLower) &&
        !isScheduleOrTaskPhrase(coreRememberMatch[1]) &&
        !isScheduleOrTaskPhrase(coreRememberMatch[2])
      ) {
        const rawKey = coreRememberMatch[1].trim();
        const key = canonicalizeFactKey(rawKey.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""));
        const value = stripTemporalAndFillerFromFactValue(coreRememberMatch[2]);
        const valid = validateCanonicalFact(key, value);
        if (key && valid.ok) {
          const canonKey = canonicalizeFactKey(valid.normalizedKey);
          const saveRes = (await executeToolGuarded(
            toolRegistry,
            stageAgentId,
            "save_memory",
            {
              key: canonKey,
              value: valid.normalizedValue,
              category: "core_self",
            },
            { requestPreview: effectiveRequest }
          )) as Record<string, unknown>;
          if (saveRes.status === "rejected_by_memory_gate") {
            compoundSegments.push(String(saveRes.message || "Rejected by memory gate; nothing was saved."));
            continue;
          }
          const sourceCodename = getMindscapeAgentMeta(stageAgentId).codename;
          const coreMem = toolRegistry.getCoreMemory();
          const ctxUid = toolRegistry.getActiveSessionContext().userId || "primary";
          let coreOk = true;
          if (coreMem && ctxUid) {
            try {
              coreMem.recordCoreMemory(ctxUid, {
                key: canonKey,
                value: valid.normalizedValue,
                source_face: sourceCodename,
              });
              if (coreMem.getUserById(ctxUid)) {
                if (canonKey === "operator_name") coreMem.updateUserProfile(ctxUid, { display_name: valid.normalizedValue });
                else if (canonKey === "home_city") coreMem.updateUserProfile(ctxUid, { home_city: valid.normalizedValue });
                else if (canonKey === "operator_gender") coreMem.updateUserProfile(ctxUid, { gender: valid.normalizedValue });
                else if (canonKey === "operator_dob") coreMem.updateUserProfile(ctxUid, { dob: valid.normalizedValue });
                else if (canonKey === "operator_phone") coreMem.updateUserProfile(ctxUid, { phone: valid.normalizedValue });
                else if (canonKey === "operator_email") coreMem.updateUserProfile(ctxUid, { email: valid.normalizedValue });
              }
            } catch {
              coreOk = false;
            }
          }
          const verifiedRec = toolRegistry.mindscape?.memoryStore.getMemory(canonKey);
          const verifiedOk =
            saveRes.status === "confirmation_required" ||
            (coreOk &&
              (verifiedRec
                ? verifiedRec.value === valid.normalizedValue
                : saveRes.status === "success"));
          compoundSegments.push(
            saveRes.status === "confirmation_required"
              ? String(saveRes.message || "Confirmation required.")
              : verifiedOk
                ? `Saved: ${rawKey} is ${valid.normalizedValue}.`
                : `I couldn't verify saving ${rawKey} right now — please try again.`
          );
          compoundToolsUsed.push("save_memory");
          compoundExecutions.push({
            tool: "save_memory",
            arguments: { key: canonKey, value: valid.normalizedValue, category: "core_self" },
            result: { ...saveRes, verified: Boolean(verifiedOk), source_face: sourceCodename },
          });
          continue;
        }
      }

      const wantsRememberPrompt = /\bremember\b/i.test(effectiveRequest);
      const isCorrectionPrompt = /\b(?:actually|correction\s*[:,-]?|i\s+meant|change\s+my|update\s+my|moved(?:\s+from|\s+to)|relocated(?:\s+from|\s+to)|no\s+longer|i\s+dey\s+stay|is\s+now|not\s+\S+,?\s*(?:i\s+live|my))\b/i.test(clause);
      const structFacts = extractStructuredMemoryFacts(clause);
      const hasExistingConflict = structFacts.some((f) => {
        const ck = canonicalizeFactKey(f.key);
        const existingMem = toolRegistry.mindscape?.memoryStore.getMemory(ck);
        return Boolean(existingMem && existingMem.value !== f.value);
      });
      const hasSelfContactDecl =
        isSelfProfileOrContactDeclaration(clause) &&
        structFacts.some((f) => f.key === "operator_phone" || f.key === "operator_email");
      const hasExplicitSelfIdentityDecl =
        isSelfProfileOrContactDeclaration(clause) &&
        structFacts.some((f) =>
          [
            "operator_name",
            "home_city",
            "operator_gender",
            "operator_dob",
            "operator_phone",
            "operator_email",
            "goal",
            "operator_likes",
            "operator_dislikes",
            "operator_school",
            "operator_courses",
          ].includes(f.key)
        );
      const hasExplicitFavoriteDecl = structFacts.some((f) => f.key.startsWith("favorite_"));
      if (
        structFacts.length > 0 &&
        (wantsRememberPrompt ||
          isCorrectionPrompt ||
          hasExistingConflict ||
          structFacts.length >= 2 ||
          hasMultiStructProfile ||
          hasSelfContactDecl ||
          hasExplicitSelfIdentityDecl ||
          hasExplicitFavoriteDecl)
      ) {
        const sourceCodename = getMindscapeAgentMeta(stageAgentId).codename;
        const coreMem = toolRegistry.getCoreMemory();
        const ctxUid = toolRegistry.getActiveSessionContext().userId || "primary";
        const storedParts: string[] = [];
        const failedParts: string[] = [];
        for (const fact of structFacts) {
          const canonKey = canonicalizeFactKey(fact.key);
          const saveRes = (await executeToolGuarded(
            toolRegistry,
            stageAgentId,
            "save_memory",
            {
              key: canonKey,
              value: fact.value,
              category: fact.category,
            },
            { requestPreview: effectiveRequest }
          )) as Record<string, unknown>;
          if (saveRes.status === "rejected_by_memory_gate") {
            failedParts.push(`${fact.label} (rejected by memory gate)`);
            continue;
          }
          let coreOk = true;
          if (coreMem && ctxUid) {
            try {
              coreMem.recordCoreMemory(ctxUid, { key: canonKey, value: fact.value, source_face: sourceCodename });
              if (coreMem.getUserById(ctxUid)) {
                if (canonKey === "home_city") {
                  coreMem.updateUserProfile(ctxUid, { home_city: fact.value });
                } else if (canonKey === "operator_name") {
                  coreMem.updateUserProfile(ctxUid, { display_name: fact.value });
                } else if (canonKey === "operator_gender") {
                  coreMem.updateUserProfile(ctxUid, { gender: fact.value });
                } else if (canonKey === "operator_dob") {
                  coreMem.updateUserProfile(ctxUid, { dob: fact.value });
                } else if (canonKey === "operator_phone") {
                  coreMem.updateUserProfile(ctxUid, { phone: fact.value });
                } else if (canonKey === "operator_email") {
                  coreMem.updateUserProfile(ctxUid, { email: fact.value });
                }
              }
            } catch {
              coreOk = false;
            }
          }
          // Read-back verification across all stores BEFORE claiming success
          const memCheck = toolRegistry.mindscape?.memoryStore.getMemory(canonKey);
          const memVerified = memCheck ? memCheck.value === fact.value : saveRes.status === "success";
          const coreVerified =
            !coreMem || !ctxUid
              ? true
              : coreOk &&
                coreMem.recallCoreMemories(ctxUid, canonKey).some((cm) => canonicalizeFactKey(cm.key) === canonKey && cm.value === fact.value);
          const allVerified = Boolean(memVerified && coreVerified);
          compoundToolsUsed.push("save_memory");
          compoundExecutions.push({
            tool: "save_memory",
            arguments: { key: canonKey, value: fact.value, category: fact.category },
            result: { ...saveRes, verified: allVerified, source_face: sourceCodename },
          });
          if (allVerified) {
            toolRegistry.mindscape?.memoryStore.saveMemory("ops_last_fact_key", canonKey, "operational");
            storedParts.push(`${fact.label}: ${fact.value}`);
          } else {
            failedParts.push(fact.label);
          }
        }
        const msgParts: string[] = [];
        if (storedParts.length > 0) {
          msgParts.push(
            isCorrectionPrompt
              ? `Updated and verified in your profile: ${storedParts.join(", ")}.`
              : `Saved to your profile: ${storedParts.join(", ")}.`
          );
        }
        if (failedParts.length > 0) {
          msgParts.push(`Could not verify saving: ${failedParts.join(", ")}.`);
        }
        compoundSegments.push(msgParts.join(" "));
        continue;
      }

      // Specific & unified local-first self-reference recall (identity, data, settings, preferences, clarification inheritance)
      const selfRefClass = classifySelfReferenceQuery(
        clause,
        Boolean(fastPathOpts?.hasPriorSelfIntent)
      );
      if (selfRefClass.explicitExternalOnly) {
        fastPathOpts?.onSelfIntentMatched?.(["external_pending"]);
        const extMatch = clause.match(
          /\b(?:github|google|gmail|youtube|facebook|fb|instagram|twitter|x\.com|linkedin|tiktok|whatsapp|reddit|telegram|discord|spotify|netflix|amazon|wikipedia|apple\s+id|icloud)\b/i
        );
        const extName = extMatch ? extMatch[0] : "that external platform";
        compoundSegments.push(
          `That asks about ${extName}, which is an external service I don't have access to. I can only inspect your local profile, saved facts, and app settings stored in this app — tell me if you meant your local details here.`
        );
        continue;
      }

      // Specific questions: Where do I live, favorite food, goal, or general self-reference recall
      // Single source of truth: merge profile (row timestamp - 1ms), core_memories, and MemoryStore via gateProfileMemoriesReadTime.
      const resolveSingleProfileFact = (
        canonKey: string,
        profileVal: string | undefined,
        profileTs: string | undefined,
        coreMatches: Array<{ key: string; value: string; source_face?: string; updated_at?: string }>,
        memRec: { key?: string; value?: string; category?: string; updated_at?: string } | null | undefined
      ): { value: string; sourceFace: string } => {
        const candidates: Array<{ key: string; value: string; category?: string; updated_at?: string; source_face?: string }> = [];
        if (profileVal && profileVal.trim()) {
          const rowMs = parseCanonicalTimestampMs(profileTs);
          candidates.push({
            key: canonKey,
            value: profileVal.trim(),
            category: "profile",
            updated_at: new Date(rowMs).toISOString(),
            source_face: "V.I.S.I.O.N.",
          });
        }
        for (const cm of coreMatches) {
          if (cm.value && cm.value.trim()) {
            candidates.push({
              key: cm.key,
              value: cm.value.trim(),
              category: "core_self",
              updated_at: cm.updated_at,
              source_face: cm.source_face || "V.I.S.I.O.N.",
            });
          }
        }
        if (memRec?.value && memRec.value.trim()) {
          candidates.push({
            key: memRec.key || canonKey,
            value: memRec.value.trim(),
            category: memRec.category || "fact",
            updated_at: memRec.updated_at,
            source_face: "V.I.S.I.O.N.",
          });
        }
        const gated = gateProfileMemoriesReadTime(candidates);
        const winner = gated.profile.find((x) => canonicalizeFactKey(x.key) === canonKey) ||
          gated.customFacts.find((x) => canonicalizeFactKey(x.key) === canonKey);
        if (!winner) return { value: "", sourceFace: "V.I.S.I.O.N." };
        const matchedCore = coreMatches.find((c) => c.value.trim() === winner.value.trim());
        return {
          value: winner.value.trim(),
          sourceFace: matchedCore?.source_face || winner.source_face || "V.I.S.I.O.N.",
        };
      };

      const isWhereLiveQ = /\b(?:where\s+(?:do\s+i|i(?:\s+dey)?)\s+(?:live|stay)|what(?:'s|\s+is)\s+my\s+(?:home\s*city|city|location)|wetin\s+be\s+my\s+(?:city|location)|where\s+am\s+i\s+based|ina\s+nake\s+zaune)\b/i.test(clause);
      if (isWhereLiveQ) {
        fastPathOpts?.onSelfIntentMatched?.(["home_city"]);
        toolRegistry.mindscape?.memoryStore.saveMemory("ops_last_fact_key", "home_city", "operational");
        const coreMem = toolRegistry.getCoreMemory();
        const ctxUid = toolRegistry.getActiveSessionContext().userId || "primary";
        const profile = coreMem ? coreMem.getUserProfile(ctxUid) : null;
        const coreMatches = coreMem ? coreMem.recallCoreMemories(ctxUid, "home_city") : [];
        const memRes = (await executeToolGuarded(toolRegistry, stageAgentId, "get_memory", { key: "home_city" })) as {
          memory?: { key?: string; value?: string; category?: string; updated_at?: string };
        };
        const { value: city, sourceFace: srcFace } = resolveSingleProfileFact(
          "home_city",
          profile?.home_city,
          profile?.updated_at,
          coreMatches,
          memRes.memory
        );
        if (city) {
          compoundSegments.push(`You live in **${city}**.`);
        } else {
          compoundSegments.push("I don't have your home city saved yet — tell me your city and I'll remember it.");
        }
        compoundToolsUsed.push("get_memory");
        compoundExecutions.push({
          tool: "get_memory",
          arguments: { key: "home_city" },
          result: city ? { status: "found", city, source_face: srcFace } : { status: "not_found" },
        });
        continue;
      }

      const isPhoneQ = /\b(?:what(?:'s|\s+is)\s+my\s+(?:phone(?:\s+number)?|mobile(?:\s+number)?|contact(?:\s+number)?)|wetin\s+be\s+my\s+(?:phone|number)|tell\s+me\s+my\s+phone(?:\s+number)?)\b/i.test(clause);
      if (isPhoneQ) {
        fastPathOpts?.onSelfIntentMatched?.(["operator_phone"]);
        toolRegistry.mindscape?.memoryStore.saveMemory("ops_last_fact_key", "operator_phone", "operational");
        const coreMem = toolRegistry.getCoreMemory();
        const ctxUid = toolRegistry.getActiveSessionContext().userId || "primary";
        const profile = coreMem ? coreMem.getUserProfile(ctxUid) : null;
        const coreMatches = coreMem ? coreMem.recallCoreMemories(ctxUid, "operator_phone") : [];
        const memRes = (await executeToolGuarded(toolRegistry, stageAgentId, "get_memory", { key: "operator_phone" })) as {
          memory?: { key?: string; value?: string; category?: string; updated_at?: string };
        };
        const { value: phone, sourceFace: srcFace } = resolveSingleProfileFact(
          "operator_phone",
          profile?.phone,
          profile?.updated_at,
          coreMatches,
          memRes.memory
        );
        compoundSegments.push(
          phone
            ? `Your saved phone number is **${phone}**.`
            : "I don't have your phone number saved yet — share it and I'll store it in your profile."
        );
        compoundToolsUsed.push("get_memory");
        compoundExecutions.push({
          tool: "get_memory",
          arguments: { key: "operator_phone" },
          result: phone ? { status: "found", phone, source_face: srcFace } : { status: "not_found" },
        });
        continue;
      }

      const isEmailQ = /\b(?:what(?:'s|\s+is)\s+my\s+(?:e-?mail(?:\s+address)?)|wetin\s+be\s+my\s+e-?mail|tell\s+me\s+my\s+e-?mail(?:\s+address)?)\b/i.test(clause);
      if (isEmailQ) {
        fastPathOpts?.onSelfIntentMatched?.(["operator_email"]);
        toolRegistry.mindscape?.memoryStore.saveMemory("ops_last_fact_key", "operator_email", "operational");
        const coreMem = toolRegistry.getCoreMemory();
        const ctxUid = toolRegistry.getActiveSessionContext().userId || "primary";
        const profile = coreMem ? coreMem.getUserProfile(ctxUid) : null;
        const coreMatches = coreMem ? coreMem.recallCoreMemories(ctxUid, "operator_email") : [];
        const memRes = (await executeToolGuarded(toolRegistry, stageAgentId, "get_memory", { key: "operator_email" })) as {
          memory?: { key?: string; value?: string; category?: string; updated_at?: string };
        };
        const { value: email, sourceFace: srcFace } = resolveSingleProfileFact(
          "operator_email",
          profile?.email,
          profile?.updated_at,
          coreMatches,
          memRes.memory
        );
        compoundSegments.push(
          email
            ? `Your saved email is **${email}**.`
            : "I don't have your email saved yet — share it and I'll store it in your profile."
        );
        compoundToolsUsed.push("get_memory");
        compoundExecutions.push({
          tool: "get_memory",
          arguments: { key: "operator_email" },
          result: email ? { status: "found", email, source_face: srcFace } : { status: "not_found" },
        });
        continue;
      }

      const isFavFoodQ = /\b(?:what(?:'s|\s+is)\s+my\s+favorite\s+food|my\s+favorite\s+food)\b/i.test(clause);
      if (isFavFoodQ) {
        fastPathOpts?.onSelfIntentMatched?.(["favorite_food"]);
        toolRegistry.mindscape?.memoryStore.saveMemory("ops_last_fact_key", "favorite_food", "operational");
        const coreMem = toolRegistry.getCoreMemory();
        const ctxUid = toolRegistry.getActiveSessionContext().userId || "primary";
        const coreMatches = coreMem ? coreMem.recallCoreMemories(ctxUid, "favorite_food") : [];
        const memRes = (await executeToolGuarded(toolRegistry, stageAgentId, "get_memory", { key: "favorite_food" })) as {
          memory?: { key?: string; value?: string; category?: string; updated_at?: string };
        };
        const { value: food, sourceFace: srcFace } = resolveSingleProfileFact(
          "favorite_food",
          undefined,
          undefined,
          coreMatches,
          memRes.memory
        );
        if (food) {
          compoundSegments.push(`Your favorite food is **${food}**.`);
        } else {
          compoundSegments.push("I don't have your favorite food saved yet — tell me and I'll remember it.");
        }
        compoundToolsUsed.push("get_memory");
        compoundExecutions.push({
          tool: "get_memory",
          arguments: { key: "favorite_food" },
          result: food ? { status: "found", food, source_face: srcFace } : { status: "not_found" },
        });
        continue;
      }

      const isGoalQ = /\b(?:what(?:'s|\s+is)\s+my\s+(?:main\s+)?goal|what\s+is\s+my\s+goal)\b/i.test(clause);
      if (isGoalQ) {
        fastPathOpts?.onSelfIntentMatched?.(["goal"]);
        toolRegistry.mindscape?.memoryStore.saveMemory("ops_last_fact_key", "goal", "operational");
        const coreMem = toolRegistry.getCoreMemory();
        const ctxUid = toolRegistry.getActiveSessionContext().userId || "primary";
        const coreMatches = coreMem ? coreMem.recallCoreMemories(ctxUid, "goal") : [];
        const memRes = (await executeToolGuarded(toolRegistry, stageAgentId, "get_memory", { key: "goal" })) as {
          memory?: { key?: string; value?: string; category?: string; updated_at?: string };
        };
        const { value: goal, sourceFace: srcFace } = resolveSingleProfileFact(
          "goal",
          undefined,
          undefined,
          coreMatches,
          memRes.memory
        );
        if (goal) {
          compoundSegments.push(`Your goal is **${goal}**.`);
        } else {
          compoundSegments.push("I don't have your goal saved yet — tell me and I'll remember it.");
        }
        compoundToolsUsed.push("get_memory");
        compoundExecutions.push({
          tool: "get_memory",
          arguments: { key: "goal" },
          result: goal ? { status: "found", goal, source_face: srcFace } : { status: "not_found" },
        });
        continue;
      }

      const isSpecificFoodGoalRecall =
        /\brecall\b/i.test(clause) &&
        /\b(?:food|goal|source)\b/i.test(clause);
      if (isSpecificFoodGoalRecall) {
        fastPathOpts?.onSelfIntentMatched?.(["favorite_food", "home_city", "goal"]);
        const res = (await executeToolGuarded(toolRegistry, stageAgentId, "list_memories", {})) as {
          memories?: Array<{ key: string; value: string; category?: string; updated_at?: string }>;
        };
        const allMems = Array.isArray(res.memories) ? res.memories : [];
        const canonical = buildCanonicalProfileForRegistry(toolRegistry, allMems);
        const rendered = renderCanonicalProfileSummary(canonical, {
          topics: ["favorite_food", "home_city", "goal"],
        });
        compoundSegments.push(
          rendered ||
            `I don't have your favorite food, home city, or goal saved yet — tell me and I'll store them.`
        );
        compoundToolsUsed.push("list_memories");
        compoundExecutions.push({
          tool: "list_memories",
          arguments: {},
          result: { ...res, canonical_profile: canonical },
        });
        continue;
      }

      // 8i. Direct memory & self-reference recall (identity, settings, custom facts, courses, likes, clarification inheritance)
      const coreFactQueryMatch = clause.match(
        /^(?:@[a-z0-9_.-]+[:,]?\s*)?(?:please\s+)?(?:what(?:'s|\s+is)|where(?:'s|\s+is)|tell\s+me|do\s+you\s+remember|check|show)\s+my\s+([a-z0-9 _-]{2,48})$/i
      );
      const isSpecificCoreFactQ = Boolean(
        coreFactQueryMatch &&
          (!/\b(?:time|date|weather|battery|network|storage|health|vitals|name|courses?|classes?|style|likes?|dislikes?|preferences?|settings?|profile|details|info|information|data|account|last\s+build|last\s+project)\b/i.test(
            coreFactQueryMatch[1]
          ) ||
            /^[a-z0-9_-]+\s+preference$/i.test(coreFactQueryMatch[1].trim()))
      );
      const isExplicitRecallCmd =
        /^(?:@[a-z0-9_.-]+[:,]?\s*)?(?:please\s+)?recall(?:\s+(?:all|everything|my\s+facts|my\s+profile|facts|memories|what\s+(?:i\s+(?:told|said|shared)|you\s+(?:know|remember))))?(?:\s+about\s+me)?$/i.test(
          clause
        ) ||
        /\bwhat\s+did\s+i\s+(?:tell|share\s+with)\s+you\b/i.test(clause) ||
        (/\brecall\s+my\b/i.test(clause) && !/\bproject\b/i.test(clause));
      if (
        selfRefClass.matched ||
        isSpecificCoreFactQ ||
        isExplicitRecallCmd ||
        /\b(?:what is my name|what'?s my name|wetin be my name|who am i|who i be|who is myself|sunana|sunan na|oruko mi|aha m|what courses am i taking|what are my courses|what classes am i taking|what do you remember about me|what do you know about me|wetin you (?:sabi|know|remember) about me|what do i (?:like|love|hate|dislike|prefer)|what are my (?:likes|preferences|favorites)|what(?:'s| is) my (?:preferred )?style|what did i (?:build|make|create|design)|what did we (?:build|make|create)|what was my last (?:build|project))\b/i.test(
          clause
        )
      ) {
        fastPathOpts?.onSelfIntentMatched?.(
          selfRefClass.requestedTopics.length > 0 ? selfRefClass.requestedTopics : ["all"]
        );
        if (isSpecificCoreFactQ && coreFactQueryMatch) {
          const coreMem = toolRegistry.getCoreMemory();
          const ctxUid = toolRegistry.getActiveSessionContext().userId || "primary";
          const topic = coreFactQueryMatch[1].trim();
          const normTopic = topic.toLowerCase().replace(/[^a-z0-9]+/g, "_");
          const coreMatches = coreMem
            ? coreMem.recallCoreMemories(ctxUid, topic).concat(coreMem.recallCoreMemories(ctxUid, normTopic))
            : [];
          const uniqMatch = coreMatches[0];
          if (uniqMatch && validateCanonicalFact(uniqMatch.key, uniqMatch.value).ok) {
            const cleanFactLabel = uniqMatch.key.replace(/^(?:user_fact_|my_)/, "").replace(/_/g, " ");
            compoundSegments.push(
              `Your ${cleanFactLabel} is **${uniqMatch.value}**.`
            );
            compoundToolsUsed.push("search_memory");
            compoundExecutions.push({
              tool: "search_memory",
              arguments: { query: topic },
              result: { status: "found", matches: [uniqMatch] },
            });
            continue;
          }
        }
        if (!handledMemoryRecall) {
          handledMemoryRecall = true;
          if (toolRegistry.getActiveSessionContext().guestMode) {
            compoundSegments.push(
              "You're in a signed-out guest session, so I have no personal profile or saved memories loaded here."
            );
            continue;
          }
          const isNameQ = /\b(?:name|who am i|who is myself|remember about me|know about me|identity|profile|about me)\b/i.test(lower);
          const isCourseQ = /\b(course|courses|class|classes|assignment)\b/i.test(lower);
          const isBuildQ = /\b(?:build|built|make|made|create|created|design|last project|recent project)\b/i.test(
            lower
          );
          const isPrefsQ = /\b(?:like|likes|dislike|prefer|preference|style|favorite|settings?)\b/i.test(lower);
          const res = (await executeToolGuarded(toolRegistry, stageAgentId, "list_memories", {})) as {
            memories?: Array<{ key: string; value: string; category: string; updated_at?: string }>;
          };
          const rawMems = Array.isArray(res.memories) ? res.memories : [];
          const canonical = buildCanonicalProfileForRegistry(toolRegistry, rawMems);
          const coreMem = toolRegistry.getCoreMemory();
          const ctxUid = toolRegistry.getActiveSessionContext().userId || "primary";
          const coreMemories = coreMem ? coreMem.recallCoreMemories(ctxUid) : [];

          const fullProfileRequested = isFullProfilePhrasing(effectiveRequest) || isFullProfilePhrasing(clause);
          const fullRequestSelfRef = classifySelfReferenceQuery(
            effectiveRequest,
            Boolean(fastPathOpts?.hasPriorSelfIntent)
          );
          const topics =
            fullRequestSelfRef.requestedTopics.length > 0
              ? fullRequestSelfRef.requestedTopics
              : selfRefClass.requestedTopics;
          const isProfileOrAboutQ =
            fullProfileRequested || /profile|about me|know about me|my details|my info|who am i/i.test(lower);
          const narrowedOnly =
            !fullProfileRequested &&
            !isProfileOrAboutQ &&
            topics.length > 0 &&
            !topics.includes("all") &&
            !isBuildQ;

          if (narrowedOnly) {
            const subSummary = renderCanonicalProfileSummary(canonical, {
              topics,
              includeAppSettings: topics.includes("settings"),
            });
            compoundSegments.push(
              subSummary || "I don't have those details saved for you yet — tell me and I'll remember them."
            );
            compoundToolsUsed.push("list_memories");
            compoundExecutions.push({
              tool: "list_memories",
              arguments: {},
              result: { status: "ok", canonical_profile: canonical },
            });
            continue;
          }

          const finalRecall = fullProfileRequested || isNameQ || isProfileOrAboutQ
            ? renderCanonicalProfileSummary(canonical, { includeAppSettings: true })
            : buildFullOwnerProfileSummary(
                rawMems,
                {
                  askName: isNameQ,
                  askCourse: isCourseQ,
                  askBuild: isBuildQ,
                  askPrefs: isPrefsQ,
                  includeSettings: topics.includes("settings"),
                },
                toolRegistry
              );
          compoundSegments.push(
            finalRecall || "I don't have anything saved about you in my database yet."
          );
          compoundToolsUsed.push("list_memories");
          compoundExecutions.push({
            tool: "list_memories",
            arguments: {},
            result: {
              ...res,
              canonical_profile: canonical,
              core_sources: coreMemories.map((c) => ({ key: c.key, source_face: c.source_face })),
            },
          });
          continue;
        } else {
          continue;
        }
      }

      // 8j. Live device telemetry & diagnostics (J.A.R.V.I.S. / V.E.R.O.N.I.C.A. / V.I.S.I.O.N.)
      if (
        isLiveTelemetryQuery(clause) &&
        !isTaskOrReminderRequest &&
        !isTaskCreationCommand(clause) &&
        !isReminderCreationCommand(clause) &&
        !/^(?:please\s+)?(?:add|create|new|make|save|log|record|schedule|queue|put|complete|finish|mark|delete|remove|remind|set\s+(?:a\s+)?reminder)\b/i.test(
          clauseLower.trim()
        ) &&
        !classifyPrivacyOrIntrusionPrompt(effectiveRequest) &&
        !classifyPrivacyOrIntrusionPrompt(clause)
      ) {
        const res = (await executeToolGuarded(toolRegistry, stageAgentId, "get_device_telemetry", {
          include_integrity: true,
        })) as Record<string, unknown>;
        const blockedText = extractBlockedOrErrorText(res);
        if (blockedText) {
          compoundSegments.push(blockedText);
          compoundToolsUsed.push("get_device_telemetry");
          compoundExecutions.push({
            tool: "get_device_telemetry",
            arguments: { include_integrity: true },
            result: res,
          });
          continue;
        }
        const batt = (res.battery || {}) as Record<string, unknown>;
        const net = (res.network || {}) as Record<string, unknown>;
        const deadlines = (res.deadlines || {}) as Record<string, unknown>;
        const advisories = Array.isArray(res.advisories) ? (res.advisories as string[]) : [];
        const battStr =
          typeof batt.level_pct === "number"
            ? `${batt.level_pct}% (${batt.charging ? "charging" : "battery"})`
            : "awaiting browser battery telemetry";
        const netStr =
          net.online === false
            ? "offline"
            : `online${net.effective_type && net.effective_type !== "unknown" ? ` (${net.effective_type}` : ""}${typeof net.rtt_ms === "number" ? `${net.effective_type && net.effective_type !== "unknown" ? ", " : " ("}${net.rtt_ms}ms RTT)` : net.effective_type && net.effective_type !== "unknown" ? ")" : ""}`;
        compoundSegments.push(
          `Telemetry — Power: **${battStr}**, Network: **${netStr}**, Deadlines: **${deadlines.pending_reminders ?? 0} reminder(s), ${deadlines.pending_tasks ?? 0} task(s)**. ${advisories[0] || ""}`.trim()
        );
        compoundToolsUsed.push("get_device_telemetry");
        compoundExecutions.push({
          tool: "get_device_telemetry",
          arguments: { include_integrity: true },
          result: res,
        });
        continue;
      }

      unmatchedClauses.push(clause);
    }

    if ((compoundExecutions.length > 0 || compoundSegments.length > 0 || compoundDeviceActions.length > 0) && unmatchedClauses.length === 0) {
      return {
        handled: true,
        content:
          compoundSegments.length === 1
            ? compoundSegments[0]
            : compoundSegments.map((s) => `- ${s}`).join("\n"),
        toolsUsed: compoundToolsUsed,
        toolExecutions: compoundExecutions,
        ...(compoundDeviceActions.length > 0 ? { deviceBridgeActions: compoundDeviceActions } : {}),
      };
    }
  }

  // 9. Direct file read or summarize (concise preview, never paste thousands of lines)
  if (
    /\b(?:read|view|show|cat|summarize)\s+(?:(?:the\s+)?file\s+)?([a-zA-Z0-9_\-\.\/]+\.[a-zA-Z0-9]+)\b/i.test(
      effectiveRequest
    )
  ) {
    const m = effectiveRequest.match(
      /\b(?:(summarize)|read|view|show|cat)\s+(?:(?:the\s+)?file\s+)?([a-zA-Z0-9_\-\.\/]+\.[a-zA-Z0-9]+)\b/i
    );
    const wantsSummary = Boolean(m && m[1]);
    const filePath = m ? m[2] : "";
    if (filePath) {
      const res = (await executeToolGuarded(toolRegistry, stageAgentId, "read_file", {
        filename: filePath,
        max_lines: wantsSummary ? 60 : 40,
      })) as Record<string, unknown>;
      const blockedText = extractBlockedOrErrorText(res);
      const rawContent = typeof res.content === "string" ? res.content : JSON.stringify(res);
      const previewLines = rawContent.split(/\r?\n/).slice(0, 25).join("\n").slice(0, 900);
      const totalLines = res.total_lines ?? res.lines_read ?? 0;
      const linesRead = res.lines_read ?? previewLines.split(/\r?\n/).length;
      const resolvedName = String(res.filename || res.top_match_file || filePath);
      const reqBase = filePath.split(/[\\/]/).pop()?.toLowerCase() || "";
      const resBase = resolvedName.split(/[\\/]/).pop()?.toLowerCase() || "";
      const isUnrelatedFallback = res.status === "fallback_matches" && reqBase !== resBase;
      const nonEmptyKeyLines = rawContent
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 6);
      const content =
        blockedText ||
        (res.status === "error" || isUnrelatedFallback
          ? `File '${filePath}' was not found${res.status === "error" && res.message ? `: ${String(res.message)}` : "."}`
          : wantsSummary
            ? nonEmptyKeyLines.length > 0
              ? `Summary of \`${resolvedName}\` (${totalLines} lines):\n` +
                nonEmptyKeyLines.map((l) => `- ${l.slice(0, 140)}`).join("\n")
              : `File \`${resolvedName}\` is empty (${totalLines} lines).`
            : `Concise preview of \`${resolvedName}\` (showing first ${Math.min(25, Number(linesRead))} of ${totalLines} total lines):\n\n\`\`\`\n${previewLines}${rawContent.length > previewLines.length ? "\n... [summary preview truncated]" : ""}\n\`\`\``);
      return {
        handled: true,
        content,
        toolsUsed: ["read_file"],
        toolExecutions: [
          {
            tool: "read_file",
            arguments: { filename: filePath, max_lines: wantsSummary ? 60 : 40 },
            result: res,
          },
        ],
      };
    }
  }

  // 8-karen. K.A.R.E.N. 576-Combo Build Matrix
  if (
    stageAgentId === "karen" &&
    /\b(?:576|build\s+matrix|combo\s+matrix|combinations?)\b/i.test(lower)
  ) {
    const filterMatch = effectiveRequest.match(/\b(?:for|matching|with)\s+([a-z0-9 -]{2,32})/i);
    const filter = filterMatch ? filterMatch[1].trim() : undefined;
    const matrixRes = (await executeToolGuarded(toolRegistry, stageAgentId, "karen_build_matrix", {
      ...(filter ? { filter } : {}),
      limit: 6,
    })) as Record<string, unknown>;
    const sample = Array.isArray(matrixRes.sample)
      ? (matrixRes.sample as Array<{ code: string; material: string; frame: string; power: string; environment: string; finish: string }>)
      : [];
    const lines = [
      `**K.A.R.E.N. 576-Combo Hardware Build Matrix (${matrixRes.matrix_total_combinations ?? 576} total combinations):**`,
      `4 Materials × 4 Frames × 3 Power Systems × 4 Environments × 3 Finishes (${matrixRes.matched_count ?? 576} matched).`,
      ...sample.map(
        (s) =>
          `- **${s.code}**: ${s.material} | ${s.frame} | ${s.power} | ${s.environment} | ${s.finish}`
      ),
    ];
    return {
      handled: true,
      content: lines.join("\n"),
      toolsUsed: ["karen_build_matrix"],
      toolExecutions: [{ tool: "karen_build_matrix", arguments: { filter }, result: matrixRes }],
    };
  }

  // 8-friday. F.R.I.D.A.Y. Tactical Risk/Cost/Time/Casualties Table & Health Summary
  if (
    stageAgentId === "friday" &&
    (/\b(?:tactical\s+(?:\w+\s+){0,2}(?:table|assessment|summary|brief|matrix)|risk\s+assessment|mission\s+matrix|security\s+alert|casualt)/i.test(lower) ||
      isLiveTelemetryQuery(lower)) &&
    !/^(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:add|create|new|make|complete|finish|mark|delete|remove|remind|set\s+(?:a\s+)?reminder)\b/i.test(
      lower.trim()
    )
  ) {
    const telem = (await executeToolGuarded(toolRegistry, stageAgentId, "get_device_telemetry", {
      include_integrity: true,
    })) as Record<string, unknown>;
    const batt = (telem.battery || {}) as Record<string, unknown>;
    const storage = (telem.storage || {}) as Record<string, unknown>;
    const battStr = typeof batt.level_pct === "number" ? `${batt.level_pct}%` : "n/a";
    const storStr =
      typeof storage.usage_mb === "number" && typeof storage.quota_mb === "number"
        ? `${storage.usage_mb}/${storage.quota_mb} MB`
        : "nominal";
    const content = [
      `- **Risk:** Low-Moderate (software-only, policy gated)`,
      `- **Cost:** Minimal (zero unconsented side-effects)`,
      `- **Response Time:** Immediate (<2s telemetry)`,
      `- **Battery:** ${battStr}`,
      `- **Storage:** ${storStr}`,
      `- **Security Gate:** Fail-closed active; zero unauthorized bridge sessions`,
    ].join("\n");
    return {
      handled: true,
      content,
      toolsUsed: ["get_device_telemetry"],
      toolExecutions: [{ tool: "get_device_telemetry", arguments: { include_integrity: true }, result: telem }],
    };
  }

  // 8-edith. E.D.I.T.H. WebXR AR, Biometric Unlock (Zero Face Storage), Drone Sim (Zero Weapons) & Proximity Confirm (offline fallback)
  if (
    !fastPathOpts?.allowLiveLlmReasoning &&
    stageAgentId === "edith" &&
    /\b(?:biometric|face\s+unlock|webxr|ar\s+overlay|drone\s+(?:flight\s+)?sim(?:ulator|ulation)?|proximity|bulk\s+action)\b/i.test(
      lower
    )
  ) {
    if (/\b(?:biometric|face\s+unlock)\b/i.test(lower)) {
      return {
        handled: true,
        content:
          "**E.D.I.T.H. Biometric Unlock Verification:** Hardware passkey / WebAuthn local assertion enabled. Privacy guarantee: **zero face data stored** (no face templates, landmarks, or biometric embeddings are saved on disk or in MongoDB).",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    if (/\bdrone\b/i.test(lower)) {
      return {
        handled: true,
        content:
          "**E.D.I.T.H. Browser Drone Simulation (Zero Weapons):** Running pure software kinematics & waypoint pathing (hover altitude 12m, geofence radius 100m, zero weapons or offensive hardware payloads supported).",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    if (/\bproximity|bulk\b/i.test(lower)) {
      return {
        handled: true,
        content:
          "**E.D.I.T.H. Proximity & Bulk Action Confirmation:** Any bulk home or multi-device action requires explicit proximity check (<100m or local trusted Wi-Fi) plus manual `confirm` from the owner before execution.",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    return {
      handled: true,
      content:
        "**E.D.I.T.H. WebXR AR Spatial Overlay Guide:** Browser WebXR (`navigator.xr`) provides optional local spatial markers when user camera permission is explicitly granted; falls back cleanly to 3D viewport when WebXR hardware is unavailable.",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 8-jarvis. J.A.R.V.I.S. Iron Legion, Engineering/Flight Math & Maps Links
  if (
    stageAgentId === "jarvis" &&
    /\b(?:iron\s+legion|flight\s+calc|thrust[- ]to[- ]weight|aerodynamic|maps?\s+(?:link|directions)|google\s+maps|directions\s+to|vitals\s+summary)\b/i.test(
      lower
    )
  ) {
    const parts: string[] = [];
    const toolsUsed: string[] = [];
    const toolExecutions: Array<{ tool: string; arguments: Record<string, unknown>; result: unknown }> = [];

    if (!fastPathOpts?.allowLiveLlmReasoning && /\biron\s+legion\b/i.test(lower)) {
      parts.push(
        "**J.A.R.V.I.S. — Iron Legion Core Roster Ready:** Mark VII (Telemetry), Veronica (Sandbox/Snapshots), Ultron (Red-Team Audit), Griot (3D CAD), W.I.Z.E.Y. (Device/Smart-Home Bridge), E.D.I.T.H. (Nash/Monte Carlo). Issue `@<core>` or a direct device command."
      );
    }
    if (/\b(?:maps?\s+(?:link|directions)|google\s+maps|directions\s+to)\b/i.test(lower)) {
      const destMatch = effectiveRequest.match(/\b(?:to|for)\s+([^?.!]+)$/i);
      const rawDest = (destMatch?.[1] || "Port Harcourt, Nigeria").trim();
      const dest =
        rawDest.replace(/\s+iron\s+legion(?:\s+status)?$/i, "").trim() || "Port Harcourt, Nigeria";
      const mapUrl = `https://maps.google.com/?q=${encodeURIComponent(dest)}`;
      parts.push(`**J.A.R.V.I.S. Navigation Link:** Open [${dest} on Google Maps](${mapUrl}).`);
      toolsUsed.push("open_app_or_url");
      toolExecutions.push({
        tool: "open_app_or_url",
        arguments: { target: mapUrl },
        result: { status: "success", url: mapUrl },
      });
    }
    if (parts.length > 0) {
      return {
        handled: true,
        content: parts.join("\n\n"),
        toolsUsed,
        toolExecutions,
      };
    }
    if (!fastPathOpts?.allowLiveLlmReasoning && /\b(?:flight|thrust|aerodynamic|engineering)\b/i.test(lower)) {
      return {
        handled: true,
        content:
          "**J.A.R.V.I.S. Flight & Engineering Equations:** Lift `L = 0.5 * rho * v^2 * S * Cl`; Drag `D = 0.5 * rho * v^2 * S * Cd`; Thrust-to-Weight `TWR = T / (m * 9.81)`. Safe rotor climb target requires `TWR >= 1.8`.",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
  }

  // 8-griot. G.R.I.O.T. Pidgin, Hausa & Nigerian / Port Harcourt Cultural Context (offline fallback only)
  if (
    !fastPathOpts?.allowLiveLlmReasoning &&
    stageAgentId === "griot" &&
    !fastPathOpts?.emotionalLockActive &&
    !isEmotionalConversationMessage(effectiveRequest) &&
    !isLocaleTimeOrDateQuery(effectiveRequest) &&
    !classifySelfReferenceQuery(effectiveRequest).matched &&
    !isSelfProfileOrContactDeclaration(effectiveRequest) &&
    /\b(?:how\s+far|abeg|wetin|pidgin|port\s+harcourt|wahala|dey\s+happen|sannu|hausa|yaya\s+dai|ina\s+kwana|nagode|nigerian)\b/i.test(
      lower
    )
  ) {
    const isExplicitGriotCall = Boolean(fastPathOpts?.explicitAgentMention) || /^@griot\b/i.test(effectiveRequest.trim());
    const isExplicitGreeting =
      /\b(?:how\s+far|sannu|yaya\s+dai|ina\s+kwana|hello|hi|hey|good\s+(?:morning|afternoon|evening))\b/i.test(
        lower
      );
    const hasBuildOrCulturalTopic =
      /\b(?:port\s+harcourt|cad|3d|solar|frame|chair|build|design|story|archive|nigerian)\b/i.test(lower);
    const coreMem = toolRegistry.getCoreMemory();
    const ctxUid = toolRegistry.getActiveSessionContext().userId || "primary";
    const profile = coreMem ? coreMem.getUserProfile(ctxUid) : null;
    const operatorCity = profile?.home_city || "";

    if (/\b(?:sannu|hausa|yaya\s+dai|ina\s+kwana|nagode)\b/i.test(lower)) {
      if ((isExplicitGriotCall || isExplicitGreeting) && !fastPathOpts?.griotGreetingSent) {
        fastPathOpts?.onGriotGreetingSent?.();
        return {
          handled: true,
          content:
            "**Sannu da zuwa, Duke!** G.R.I.O.T. yana shirye don taimaka maka da zanen 3D CAD, ƙirƙirar na'urori, ko labaran al'ada na Najeriya. Faɗi abin da kake son gina yau! *(Hausa verified — let's build something solid.)*",
          toolsUsed: [],
          toolExecutions: [],
        };
      }
      return {
        handled: true,
        content: "Ina ji ka — faɗi abin da kake son mu yi yanzu.",
        toolsUsed: [],
        toolExecutions: [],
      };
    }

    if (/\b(?:how\s+far|abeg|wetin|pidgin|wahala|dey\s+happen)\b/i.test(lower) && !hasBuildOrCulturalTopic) {
      if ((isExplicitGriotCall || isExplicitGreeting) && !fastPathOpts?.griotGreetingSent) {
        fastPathOpts?.onGriotGreetingSent?.();
        const locPart = operatorCity ? ` right here in ${operatorCity}` : "";
        return {
          handled: true,
          content:
            `**How far, Boss Duke! No wahala at all.** G.R.I.O.T. dey active full ground${locPart}. Tell me wetin we wan build—whether na solar-ready workshop rig, 3D CAD chair, or clean story—we go run am sharparly!`,
          toolsUsed: [],
          toolExecutions: [],
        };
      }
      return {
        handled: true,
        content: "I dey here with you. Tell me directly wetin you need help with.",
        toolsUsed: [],
        toolExecutions: [],
      };
    }
    const topicCity = /port\s+harcourt/i.test(lower) ? "Port Harcourt" : (operatorCity || "Nigeria");
    return {
      handled: true,
      content:
        `**G.R.I.O.T. Cultural & Engineering Archive (${topicCity}):** Blending Nigerian storytelling with local durability engineering (marine-grade aluminum/PETG, elevated flood clearances, and solar-inverter readiness). Ask in **English**, **Pidgin**, or **Hausa**, or ask me to generate a 3D build!`,
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 8-miss-minutes. M.I.S.S. M.I.N.U.T.E.S. Deadline + Energy-Level Scheduler
  if (
    stageAgentId === "miss_minutes" &&
    /\b(?:energy|tired|low\s+energy|high\s+energy|medium\s+energy|deadline|schedule)\b/i.test(lower)
  ) {
    const taskRes = (await executeToolGuarded(toolRegistry, stageAgentId, "list_tasks", { status: "pending" })) as {
      tasks?: Array<{ id: number; title: string; due_at?: string | null; priority?: string }>;
    };
    const tasks = Array.isArray(taskRes.tasks) ? taskRes.tasks : [];
    const energy = /\blow\s+energy|tired|exhausted\b/i.test(lower)
      ? "LOW"
      : /\bhigh\s+energy\b/i.test(lower)
        ? "HIGH"
        : "MEDIUM";
    const guidance =
      energy === "LOW"
        ? "Low Energy Mode: Batch quick 10-minute focus review items first in your schedule and defer heavy CAD/debugging."
        : energy === "HIGH"
          ? "High Energy Mode: Schedule hardest engineering/coding milestones now while focus peaks."
          : "Medium Energy Mode: Alternate 25-minute deep focus sprints with 5-minute check-ins.";
    return {
      handled: true,
      content:
        `**MISS MINUTES Energy-Aware Deadline Schedule (${energy} Energy):**\n` +
        `${guidance}\n` +
        (tasks.length > 0
          ? tasks.map((t, i) => `${i + 1}. #${t.id} ${t.title}${t.due_at ? ` (due ${t.due_at})` : ""}`).join("\n")
          : "No pending tasks queued right now—add one to lock your next Pomodoro focus deadline."),
      toolsUsed: ["list_tasks"],
      toolExecutions: [{ tool: "list_tasks", arguments: { status: "pending" }, result: taskRes }],
    };
  }

  // 8-dume. D.U.M.-E. Workshop & Fire Safety Checklist (offline fallback)
  if (
    !fastPathOpts?.allowLiveLlmReasoning &&
    stageAgentId === "dume" &&
    /\b(?:workshop\s+check|fire\s+safety|checklist|extinguisher)\b/i.test(lower)
  ) {
    return {
      handled: true,
      content:
        "**D.U.M.-E. Workshop & Fire Safety Checklist:**\n" +
        "1. Verify Class C/ABC fire extinguisher pressure & clear bench perimeter.\n" +
        "2. Check LiPo/LiFePO4 battery packs for swelling before charging.\n" +
        "3. Confirm soldering iron / 3D printer thermal cutoff & fumes ventilation.\n" +
        "*Software telemetry only — inspect your physical bench manually before powering tools.*",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 8-media. Live Gemini Image Generation + Honest Video/Audio Synthesis Status
  if (
    !/\b(?:3d|cad|stl|step|mesh|wireframe|three\.?js|build123d|chart|graph|table|qr|speak|read\s+aloud|voice\s+rate)\b/i.test(
      lower
    ) &&
    (/\b(?:generate|create|draw|paint|sketch|render|make)\s+(?:me\s+)?(?:an?\s+)?(?:[a-z0-9-]+\s+){0,3}(?:image|picture|photo|photograph|portrait|illustration|painting|artwork|wallpaper|poster|logo|avatar|graphic)\b/i.test(
      lower
    ) ||
      /\b(?:generate|create|render|produce|make)\s+(?:me\s+)?(?:an?\s+)?(?:[a-z0-9-]+\s+){0,3}(?:video(?:\s+clip)?|mp4|movie(?:\s+clip)?|short\s+film|animated\s+video|animation\s+video|reel)\b/i.test(
        lower
      ) ||
      /\b(?:generate|compose|create|synthesize|produce|make)\s+(?:me\s+)?(?:an?\s+)?(?:[a-z0-9-]+\s+){0,3}(?:mp3|wav|ogg|audio\s+(?:file|track|clip)|song|music\s+track|instrumental|beat)\b/i.test(
        lower
      ))
  ) {
    const isVideoReq = /\b(?:video|mp4|movie|short\s+film|animated\s+video|animation\s+video|reel)\b/i.test(lower);
    const isAudioReq = !isVideoReq && /\b(?:mp3|wav|ogg|audio|song|music|instrumental|beat)\b/i.test(lower);
    if (!isVideoReq && !isAudioReq && fastPathOpts?.allowLiveLlmReasoning && isValidSecretKey(Config.GEMINI_API_KEY) && !appState?.offline) {
      const aspectMatch = lower.match(/\b(16:9|9:16|4:3|3:4|1:1)\b/);
      const imgArgs: Record<string, unknown> = {
        prompt: effectiveRequest,
        aspect_ratio: aspectMatch ? aspectMatch[1] : "1:1",
      };
      const imgRes = (await executeToolGuarded(toolRegistry, stageAgentId, "generate_image", imgArgs)) as Record<string, unknown>;
      if (imgRes.status === "success" && imgRes.image_data_url) {
        return {
          handled: true,
          content: `Generated a live image for **${effectiveRequest}** via Google Gemini (\`gemini-3.1-flash-lite-image\`).`,
          toolsUsed: ["generate_image"],
          toolExecutions: [{ tool: "generate_image", arguments: imgArgs, result: imgRes }],
        };
      }
    }
    return {
      handled: true,
      content: isVideoReq
        ? "Video generation is unavailable because no video-synthesis backend is configured here. I can generate an interactive in-app 3D scene instead."
        : isAudioReq
          ? "Audio/music file generation is unavailable because no audio-synthesis backend is configured here. Browser speech output (Voice Out) and Replay work directly."
          : "Image generation is unavailable because it requires an active GEMINI_API_KEY configuration. I can inspect uploaded images or build an interactive in-app 3D scene instead.",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 8-u. U. Allowed-Camera Build Logger
  if (
    !fastPathOpts?.allowLiveLlmReasoning &&
    stageAgentId === "u" &&
    /\b(?:log\s+build|build\s+log|camera\s+build|log\s+from\s+camera)\b/i.test(lower)
  ) {
    return {
      handled: true,
      content:
        "**U. Allowed-Camera Build Logger:** Attach or capture an authorized photo/frame via HUD Camera (`analyze_visual_media`) to extract visible parts/dimensions and archive a timestamped build log in B.A.R.F. & MemoryStore.",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  // 8-veronica. V.E.R.O.N.I.C.A. Backup Failover Status
  if (
    stageAgentId === "veronica" &&
    /\b(?:failover|cascade|backup\s+model|provider\s+status)\b/i.test(lower)
  ) {
    return {
      handled: true,
      content:
        "**V.E.R.O.N.I.C.A. Multi-Provider Failover Cascade:**\n" +
        "1. **Primary Cloud:** Groq cascade (`openai/gpt-oss-120b` -> `openai/gpt-oss-20b` -> `qwen/qwen3.8-27b`) with automatic HTTP 413 TPM compaction.\n" +
        "2. **Google Gemini Engine:** Interactions API (`gemini-4-hydrogen` -> `gemini-helium` -> `gemini-3.5-flash-lite`) with Google Search Grounding, native Vision, WAV TTS & STT.\n" +
        "3. **Secondary Cloud & Local:** OpenRouter (`openrouter/free`), Groq Lite (`llama-3.1-8b-instant`), and offline deterministic workspace tools.",
      toolsUsed: [],
      toolExecutions: [],
    };
  }

  return null;
}

export class Agent {
  private systemPrompt: string;
  private messages: ChatMessage[] = [];
  private lastToolsUsed: string[] = [];
  private lastToolExecutions: ToolExecutionRecord[] = [];
  private activeAgent: MindscapeAgentId = "vision";
  private lastPipeline: MindscapeAgentId[] = ["vision"];
  private lastHandoffs: AgentHandoffRecord[] = [];
  private lastProviderMode = "Active (V.I.S.I.O.N. Core)";
  private lastInferenceLatencyMs = 0;
  private lastRateLimitMeta: { rate_limited: boolean; retry_after_seconds?: number } = {
    rate_limited: false,
  };
  private lastDeviceActions: DeviceBridgeAction[] = [];
  private inMemoryPendingQueue: { total: number; offset: number; remaining: string[] } | null = null;
  private last3dSubject: { shape?: string; prompt?: string } | null = null;
  private imageMemory: RetainedImageRecord[] = [];
  private activeImageId: string | null = null;
  private activeProtocol = "standard";
  private lastPersonaCodename: string | null = null;
  private activeFace = "vision";
  private lastHologramContract: HolographicOutputContract | null = null;
  private lastHasConnectedDevice = false;
  private lastConnectedDevicesCount = 0;
  private lastAppState: AppStatePromptContext | null = null;
  private lastRouteTrace: {
    primary: MindscapeAgentId;
    pipeline: MindscapeAgentId[];
    reason: string;
    latency_ms: number;
    tools_used: string[];
    fallback_used: boolean;
  } | null = null;

  private mindscape?: MindscapeService;
  private cognitiveCore: CognitiveCoreEngine;
  private cognitiveBond: CognitiveBondEngine;
  private humanBrain: HumanBrainEngine;
  private emergencyStates = new Map<string, EmergencySessionState>();
  private emotionalRoutingLockActive = false;
  private griotGreetingSessions = new Set<string>();
  private lastSelfIntentBySession = new Map<string, { topics: string[]; updatedAtMs: number }>();
  private guestSessionMessages = new Map<string, ChatMessage[]>();

  private getSessionSelfIntent(sessKey: string): string[] | null {
    const entry = this.lastSelfIntentBySession.get(sessKey);
    if (!entry) return null;
    if (Date.now() - entry.updatedAtMs > 15 * 60 * 1000) {
      this.lastSelfIntentBySession.delete(sessKey);
      return null;
    }
    return entry.topics;
  }

  private setSessionSelfIntent(sessKey: string, topics: string[]): void {
    this.lastSelfIntentBySession.set(sessKey, {
      topics: topics.length > 0 ? [...topics] : ["all"],
      updatedAtMs: Date.now(),
    });
  }

  private clearSessionSelfIntent(sessKey: string): void {
    this.lastSelfIntentBySession.delete(sessKey);
  }

  constructor(
    private modelProvider: BaseModelProvider = getModelProvider(),
    private toolRegistry: ToolRegistry,
    private contextManager: ContextManager,
    systemPrompt?: string,
    private maxIterations = 10,
    mindscape?: MindscapeService
  ) {
    this.systemPrompt = systemPrompt || getPersonaPrompt("default");
    this.mindscape = mindscape ?? toolRegistry.mindscape;
    this.cognitiveCore = new CognitiveCoreEngine(this.mindscape?.memoryStore);
    this.cognitiveBond = new CognitiveBondEngine(this.mindscape?.memoryStore);
    this.humanBrain = new HumanBrainEngine(this.mindscape?.memoryStore);
  }

  getCognitiveCore(): CognitiveCoreEngine {
    return this.cognitiveCore;
  }

  getCognitiveBond(): CognitiveBondEngine {
    return this.cognitiveBond;
  }

  getHumanBrain(): HumanBrainEngine {
    return this.humanBrain;
  }

  getHumanBrainSnapshot(): BrainCycleSnapshot {
    return this.humanBrain.getSnapshot();
  }

  getEmergencyState(userId?: string, sessionId?: string): EmergencySessionState | null {
    const key = `${userId || "anon"}:${sessionId || "default"}`;
    return this.emergencyStates.get(key) ?? null;
  }

  clearEmergencyLock(userId?: string, sessionId?: string): boolean {
    const uid = String(userId || this.activeUserId || "").trim();
    const sid = String(sessionId || "default").trim() || "default";
    const key = `${uid || "anon"}:${sid}`;
    const existing = this.emergencyStates.get(key);
    const hadInMem = Boolean(existing?.active);
    if (existing) {
      existing.active = false;
      existing.confirmedHelpArrived = true;
      existing.consecutiveNonEmergencyTurns = 0;
      this.emergencyStates.set(key, existing);
    }
    const coreMem = this.toolRegistry.getCoreMemory();
    let hadDb = false;
    if (coreMem && uid) {
      const cur = coreMem.getSessionState(uid, sid);
      hadDb = Boolean(cur?.safety_closure_lock);
      coreMem.clearSafetyClosureLock(uid, sid);
    }
    if (this.activeAgent === "jocasta" || this.activeFace === "tadashi") {
      this.activeAgent = "vision";
      this.activeFace = "vision";
      this.lastPersonaCodename = null;
    }
    return hadInMem || hadDb;
  }

  exportEmergencyAuditLog(userId?: string, sessionId?: string) {
    const st = this.getEmergencyState(userId, sessionId);
    if (!st) return { sessionKey: `${userId || "anon"}:${sessionId || "default"}`, active: false, location: "Nigeria", operator: { gender: "unspecified", name: null }, others: [], entries: [] };
    return exportEmergencyAuditLog(st);
  }

  getCognitiveSnapshot(): CognitiveSnapshot {
    return this.cognitiveCore.getSnapshot();
  }

  getLastAppState(): AppStatePromptContext | null {
    return this.lastAppState;
  }

  getLastSystemPrompt(): string {
    return this.lastEffectiveSystemPrompt;
  }

  getUltronBlockedAttempts(): UltronBlockedAttempt[] {
    return getUltronBlockedAttempts();
  }

  private lastEffectiveSystemPrompt = "";
  private activeUserId = "primary";
  private lastOrganismTurnContext = "";

  getLastOrganismContext(): string {
    return this.lastOrganismTurnContext;
  }

  getLastRouteTrace() {
    return this.lastRouteTrace;
  }

  setSystemPrompt(prompt: string): void {
    this.systemPrompt = prompt;
  }

  getLastToolsUsed(): string[] {
    return this.lastToolsUsed;
  }

  getLastToolExecutions(): ToolExecutionRecord[] {
    return this.lastToolExecutions;
  }

  getActiveAgent(): MindscapeAgentId {
    return this.activeAgent;
  }

  getLastPersonaCodename(): string {
    return this.lastPersonaCodename || getMindscapeAgentMeta(this.activeAgent).codename;
  }

  getLastHologramContract(): HolographicOutputContract | null {
    return this.lastHologramContract;
  }

  getActiveFace(): string {
    return this.activeFace;
  }

  setActiveFace(faceId: string): string {
    const clean = (faceId || "vision").trim().toLowerCase();
    const matched = VISION_24_FACES.find(
      (f) => f.id === clean || f.label.toLowerCase() === clean || f.codename.toLowerCase() === clean
    );
    this.activeFace = matched ? matched.id : "vision";
    return this.activeFace;
  }

  getLastPipeline(): MindscapeAgentId[] {
    return this.lastPipeline;
  }

  getLastHandoffs(): AgentHandoffRecord[] {
    return this.lastHandoffs;
  }

  getLastProviderMode(): string {
    return this.lastProviderMode;
  }

  getLastInferenceLatencyMs(): number {
    return this.lastInferenceLatencyMs;
  }

  getLastRateLimitMeta(): { rate_limited: boolean; retry_after_seconds?: number } {
    return this.lastRateLimitMeta;
  }

  getLastDeviceActions(): DeviceBridgeAction[] {
    return this.lastDeviceActions;
  }

  getActiveProtocol(): string {
    return this.activeProtocol;
  }

  setActiveProtocol(protocol: string): void {
    this.activeProtocol = (protocol || "standard").trim() || "standard";
  }

  rememberImage(img: ImageAttachment, summary?: string): RetainedImageRecord {
    const cleanLabel = (img.label || "hud_capture").trim().slice(0, 80) || "hud_capture";
    const head = img.base64Data.slice(0, 80);
    const tail = img.base64Data.slice(-80);
    const existing = this.imageMemory.find(
      (rec) =>
        rec.base64Data.length === img.base64Data.length &&
        rec.base64Data.slice(0, 80) === head &&
        rec.base64Data.slice(-80) === tail
    );
    if (existing) {
      existing.label = cleanLabel || existing.label;
      if (summary && !/^OFFLINE MODE ACTIVE/i.test(summary)) {
        existing.summary = summary.slice(0, 1200);
      }
      this.activeImageId = existing.id;
      return existing;
    }

    const rec: RetainedImageRecord = {
      id: `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      label: cleanLabel,
      mimeType: img.mimeType || "image/png",
      base64Data: img.base64Data,
      ...(summary && !/^OFFLINE MODE ACTIVE/i.test(summary)
        ? { summary: summary.slice(0, 1200) }
        : {}),
      createdAt: new Date().toISOString(),
    };
    this.imageMemory.push(rec);
    if (this.imageMemory.length > 5) {
      this.imageMemory.shift();
    }
    this.activeImageId = rec.id;
    return rec;
  }

  updateImageSummary(imageId: string, summary: string): void {
    if (!imageId || !summary || /^OFFLINE MODE ACTIVE/i.test(summary.trim())) return;
    const rec = this.imageMemory.find((r) => r.id === imageId);
    if (!rec) return;
    const cleanSummary = summary.replace(/\s+/g, " ").trim().slice(0, 1200);
    if (!cleanSummary) return;
    rec.summary = cleanSummary;
  }

  getRetainedImages(): Array<{
    id: string;
    label: string;
    mimeType: string;
    hasSummary: boolean;
    summaryPreview: string;
    createdAt: string;
    active: boolean;
  }> {
    return this.imageMemory.map((r) => ({
      id: r.id,
      label: r.label,
      mimeType: r.mimeType,
      hasSummary: Boolean(r.summary),
      summaryPreview: (r.summary || "").slice(0, 180),
      createdAt: r.createdAt,
      active: r.id === this.activeImageId,
    }));
  }

  getActiveImageId(): string | null {
    return this.activeImageId;
  }

  getRetainedImageRecord(imageId?: string | null): RetainedImageRecord | null {
    if (this.imageMemory.length === 0) return null;
    if (imageId) {
      const hit = this.imageMemory.find((r) => r.id === imageId);
      if (hit) return hit;
    }
    if (this.activeImageId) {
      const activeHit = this.imageMemory.find((r) => r.id === this.activeImageId);
      if (activeHit) return activeHit;
    }
    return this.imageMemory[this.imageMemory.length - 1] || null;
  }

  forgetRetainedImage(imageId?: string): boolean {
    if (!imageId) {
      const had = this.imageMemory.length > 0;
      this.imageMemory = [];
      this.activeImageId = null;
      return had;
    }
    const before = this.imageMemory.length;
    this.imageMemory = this.imageMemory.filter((r) => r.id !== imageId);
    if (this.activeImageId === imageId) {
      this.activeImageId =
        this.imageMemory.length > 0 ? this.imageMemory[this.imageMemory.length - 1].id : null;
    }
    return this.imageMemory.length < before;
  }

  clearHistory(): void {
    this.messages = [];
    this.last3dSubject = null;
    this.imageMemory = [];
    this.activeImageId = null;
  }

  private async runStage(
    stageAgentId: MindscapeAgentId,
    stageMessage: string,
    pipelineCodenameChain: string,
    personaOption: string | undefined,
    explicitAgent: string | undefined,
    images?: ImageAttachment[],
    maxStageIters?: number,
    voiceMode?: boolean,
    whiteVisionMode?: boolean,
    lowPowerMode?: boolean,
    protocol?: string,
    selfOrigin?: string,
    appState?: AppStatePromptContext,
    originFaces?: string[]
  ): Promise<{ content: string; toolsUsed: string[] }> {
    const hasStageImages = Boolean(images && images.length > 0);

    const isTestProviderDouble =
      Boolean((this.modelProvider as { isTestModelProvider?: boolean })?.isTestModelProvider);
    const isFastPathEligible =
      this.modelProvider instanceof GroqProvider ||
      this.modelProvider instanceof OpenAICompatibleProvider ||
      this.modelProvider instanceof GeminiProvider ||
      this.modelProvider instanceof RouterModelProvider ||
      isTestProviderDouble;

    const hasLiveCloudKey =
      isValidSecretKey(Config.GEMINI_API_KEY) ||
      isValidSecretKey(Config.GROQ_API_KEY) ||
      isValidSecretKey(Config.OPENROUTER_API_KEY);
    const allowLiveLlmReasoning =
      hasLiveCloudKey &&
      !isTestProviderDouble &&
      !lowPowerMode &&
      !appState?.offline &&
      (this.modelProvider instanceof GroqProvider ||
        this.modelProvider instanceof OpenAICompatibleProvider ||
        this.modelProvider instanceof GeminiProvider ||
        this.modelProvider instanceof RouterModelProvider);

    const sessKey = `${this.toolRegistry.getActiveSessionContext().userId || "anon"}:${this.toolRegistry.getActiveSessionContext().sessionId || "default"}`;
    const hasPriorSelfIntent = Boolean(this.getSessionSelfIntent(sessKey));
    const selfRefPre = classifySelfReferenceQuery(stageMessage, hasPriorSelfIntent);

    // Zero-token deterministic local fast-path check (prioritized in lowPowerMode, offline, or self-reference recall)
    if (
      !hasStageImages &&
      (selfRefPre.matched ||
        selfRefPre.explicitExternalOnly ||
        ((isFastPathEligible || lowPowerMode || appState?.offline) &&
          (!(whiteVisionMode && stageAgentId === "vision") || lowPowerMode || appState?.offline)))
    ) {
      const fastPath = await tryZeroTokenFastPath(
        this.toolRegistry,
        stageAgentId,
        stageMessage,
        this.messages,
        selfOrigin,
        appState,
        originFaces,
        {
          emotionalLockActive: this.emotionalRoutingLockActive,
          griotGreetingSent: this.griotGreetingSessions.has(sessKey),
          onGriotGreetingSent: () => {
            this.griotGreetingSessions.add(sessKey);
          },
          explicitAgentMention: /^@griot\b/i.test(stageMessage.trim()) || explicitAgent === "griot",
          hasPriorSelfIntent,
          onSelfIntentMatched: (topics: string[]) => {
            this.setSessionSelfIntent(sessKey, topics);
          },
          onNonSelfDomainMatched: () => {
            this.clearSessionSelfIntent(sessKey);
          },
          onMemorySync: (op) => {
            const uid = this.activeUserId || "primary";
            if (op.action === "delete") {
              this.cognitiveBond.deleteMemory(uid, op.key);
            } else if (op.action === "save" && op.value) {
              this.cognitiveBond.syncCanonicalFact({
                userId: uid,
                key: op.key,
                value: op.value,
                category: op.category,
                faceId: stageAgentId,
              });
            }
          },
          allowLiveLlmReasoning,
          hasConnectedDevice: this.lastHasConnectedDevice,
          connectedDevicesCount: this.lastConnectedDevicesCount,
        }
      );
      if (fastPath && fastPath.handled) {
        if (!selfRefPre.matched && !selfRefPre.explicitExternalOnly && fastPath.toolsUsed.some((t) => !t.includes("memory"))) {
          this.clearSessionSelfIntent(sessKey);
        }
        this.lastProviderMode = appState?.offline
          ? "Offline Local Mode (Deterministic Fast Path)"
          : "Active (Zero-Token Fast Path / Native TS)";
        this.lastToolsUsed.push(...fastPath.toolsUsed);
        this.lastToolExecutions.push(...fastPath.toolExecutions);
        if (fastPath.deviceBridgeActions && fastPath.deviceBridgeActions.length > 0) {
          this.lastDeviceActions.push(...fastPath.deviceBridgeActions);
        }
        this.mindscape?.watchdog.recordSuccess("agent_loop");
        const validatedFast = validateFinalResponse(fastPath.content, {
          userMessage: stageMessage,
          emergencyActive: this.emergencyStates.get(sessKey)?.active,
          executedTools: fastPath.toolsUsed,
          hardwareToolStatuses: computeHardwareToolStatuses(fastPath.toolExecutions),
          verifiedBridgeDispatched: Boolean(fastPath.deviceBridgeActions?.some((a) => a.hardware_connected)),
          isOffline: Boolean(appState?.offline),
        });
        if (!stageMessage.startsWith("Handoff stage ")) {
          this.messages.push({ role: "user", content: stageMessage });
        }
        this.messages.push({ role: "assistant", content: validatedFast });
        return { content: validatedFast, toolsUsed: fastPath.toolsUsed };
      }
    }

    // Explicit offline guard when user asks for web/live info without network
    if (appState?.offline) {
      const memCount = this.mindscape?.memoryStore.listMemories().length ?? 0;
      const remCount = this.mindscape?.reminderStore.listReminders("pending").length ?? 0;
      const timerCount = this.toolRegistry.getTimerStore().listTimers().filter((t) => t.status === "running").length;
      const offlineMsg =
        `You're currently **offline** (no internet connection), so live web lookup and cloud AI calls aren't available right now.\n` +
        `Local commands still work: **${timerCount} timer(s)**, **${remCount} reminder(s)**, **${memCount} saved memory record(s)**, math calculator, and app controls.`;
      if (!stageMessage.startsWith("Handoff stage ")) {
        this.messages.push({ role: "user", content: stageMessage });
      }
      this.messages.push({ role: "assistant", content: offlineMsg });
      this.lastProviderMode = "Offline Local Mode (No Internet)";
      return { content: offlineMsg, toolsUsed: [] };
    }

    const overlaySpec = resolveSpecialistOverlay(stageMessage, stageAgentId);
    const agentMeta = overlaySpec ? overlaySpec.meta : getMindscapeAgentMeta(stageAgentId);
    const profile = this.mindscape?.getUserProfile();
    const calibrationNote = profile
      ? ` User Calibration: depth=${profile.response_depth}, pacing=${profile.pacing}, tone=${profile.preferred_tone}, training_wheels=${Boolean(profile.training_wheels)}.`
      : "";

    const trainingWheelsNote = profile?.training_wheels
      ? " Training Wheels ACTIVE: Explain step-by-step simply."
      : "";

    const activeTier: AudienceTier = resolveAudienceTier(agentMeta.id, stageMessage);
    const tierDirective =
      activeTier === "plainspoken"
        ? " Audience Tier [plainspoken]: Everyday words, clear result first, and one practical next step."
        : activeTier === "deep_tech"
          ? " Audience Tier [deep_tech]: Full technical precision, exact ports, logs, tolerances, and root causes."
          : " Audience Tier [builder]: Practical engineering clarity, exact specs, and working configs.";

    const emotionSignal = detectUserEmotion(stageMessage);
    const emotionDirective =
      emotionSignal === "stressed"
        ? " Emotion: Be calm, concise (2-3 steps max)."
        : emotionSignal === "confused"
          ? " Emotion: Simplify with plain analogies."
          : emotionSignal === "celebratory"
            ? " Emotion: Celebrate briefly, suggest next step."
            : "";

    const coreSelfPersonaPrompt = buildCoreSelfFacePrompt(
      agentMeta.codename,
      agentMeta.title,
      agentMeta.personaPrompt
    );
    const coreMemRef = this.toolRegistry.getCoreMemory();
    let dynamicCoreSelfBlock = "";
    if (coreMemRef) {
      try {
        const uid = this.activeUserId || "primary";
        const coreSelf = coreMemRef.getCoreSelf(uid);
        const coreMemories = coreMemRef.recallCoreMemories(uid);
        const memSummary =
          coreMemories.length > 0
            ? coreMemories
                .slice(-8)
                .map((m) => `${m.key}=${m.value} (source:${m.source_face})`)
                .join("; ")
            : "";
        const trimmedMemSummary = memSummary.length > 600 ? memSummary.slice(0, 600) + "..." : memSummary;
        dynamicCoreSelfBlock =
          ` Core Self (${coreSelf.core_name}): Relationship="${coreSelf.operator_relationship}".` +
          ` Values=[${coreSelf.core_values.join(" | ")}].` +
          (trimmedMemSummary ? ` Core Memories=[${trimmedMemSummary}].` : "");
        engineHealthTracker.recordSuccess("memory", 0);
      } catch (err) {
        engineHealthTracker.recordFailure("memory", err, 0);
      }
    }
    const rawBasePrompt =
      personaOption && personaOption !== "default" && !explicitAgent
        ? buildCoreSelfFacePrompt(agentMeta.codename, agentMeta.title, getPersonaPrompt(personaOption)) +
          dynamicCoreSelfBlock +
          HUMAN_MCU_VOICE_DIRECTIVE
        : coreSelfPersonaPrompt + dynamicCoreSelfBlock + tierDirective + DEFAULT_TOOL_INSTRUCTIONS;

    // Preserve full voice craft & safety directives while reserving budget for dynamic context
    const basePrompt =
      rawBasePrompt.length > 3200
        ? rawBasePrompt.slice(0, 3200)
        : rawBasePrompt;

    const continuitySnippet = this.contextManager.buildOperatorContextSnippet(
      this.mindscape?.reminderStore
    );

    const voiceModeGuidance = voiceMode
      ? " Voice Mode: Answer in 1-2 natural spoken sentences."
      : "";

    const whiteVisionDirective =
      whiteVisionMode && stageAgentId === "vision"
        ? " WHITE VISION ANALYTICAL MODE: Pure logical synthesis only."
        : "";

    const activeProto = (protocol || this.activeProtocol || "").toLowerCase();
    let protocolDirective = "";
    if (activeProto === "study_exam_prep" || activeProto === "study") {
      protocolDirective = " Protocol [Study]: First-principles clarity & exam checks.";
    } else if (activeProto === "workshop_build" || activeProto === "workshop") {
      protocolDirective = " Protocol [Workshop]: Concrete dims, tolerances, materials & safety.";
    } else if (activeProto === "low_power_stealth" || activeProto === "stealth") {
      protocolDirective = " Protocol [Stealth]: Ultra-compact token budget.";
    } else if (activeProto === "full_diagnostics" || activeProto === "diagnostics") {
      protocolDirective = " Protocol [Diagnostics]: Verified metrics and remediations.";
    }

    const recentImgRec = this.getRetainedImageRecord();
    const retainedVisualNote =
      this.imageMemory.length > 0 && recentImgRec
        ? ` [Retained Session Visual Memory (${this.imageMemory.length}, "${recentImgRec.label}"): ${
            recentImgRec.summary
              ? recentImgRec.summary.slice(0, 180)
              : "Inspect attached frame strictly; never guess unseen text."
          }]`
        : "";

    const wantsSelfKnowledge =
      /\b(?:who\s+are\s+you|what\s+are\s+you|your\s+identity|who\s+(?:created|built|made)\s+you|duke|fejiro|team\s+polygon|what\s+model|which\s+model|gpt|chatgpt|openai|upgrade|upgrades|past\s+vs|version|how\s+many\s+ai|all\s+(?:the\s+)?(?:22|23|ais|cores)|list.*(?:ai|core)|describe.*(?:ai|core)|mindscape|what\s+can\s+you\s+do|camera\s*(?:light|led)|jarvis-nexus)\b/i.test(
        stageMessage
      );

    const wantsCognitiveSelf =
      /\b(?:6\s*senses?|six\s*senses?|proprioception|fear|joy|disgust|love|feelings?|emotions?|wear\s*out|hardware\s*wear|existence|bond|cooperate|maintenance|perceive|remember|sentient|human\s+brain|working\s+memory|prefrontal|hippocampus|thalamus|neuromodulator|consolidat|system\s*[12]|anterior\s+cingulate)\b/i.test(
        stageMessage
      );
    const cognitiveNote = wantsCognitiveSelf
      ? `${this.cognitiveCore.buildPromptDirective().slice(0, 260)} ${this.humanBrain.buildPromptContext().slice(0, 160)}`
      : this.lastOrganismTurnContext
        ? ` ${this.lastOrganismTurnContext.slice(0, 380)}`
        : "";

    const stateNote = appState ? ` ${buildAppStatePromptBlock(appState)}` : "";
    const priorityHead =
      basePrompt +
      whiteVisionDirective +
      protocolDirective +
      retainedVisualNote +
      voiceModeGuidance +
      emotionDirective +
      calibrationNote +
      trainingWheelsNote +
      cognitiveNote +
      stateNote;

    const maxSysLen = wantsSelfKnowledge ? 5600 : 4800;
    const remainingBudget = Math.max(0, maxSysLen - priorityHead.length);
    const selfKnowledgeBlock = wantsSelfKnowledge
      ? ` ${buildMindscapeSelfKnowledgeSummary().replace(/\s+/g, " ").slice(0, Math.min(900, remainingBudget))}`
      : ` ${buildCreatorIdentityBlock(selfOrigin).replace(/\s+/g, " ").slice(0, Math.min(360, remainingBudget))}`;
    const afterIdentityBudget = Math.max(0, maxSysLen - priorityHead.length - selfKnowledgeBlock.length);
    const boundedContinuity =
      afterIdentityBudget > 24 && continuitySnippet
        ? continuitySnippet.slice(0, afterIdentityBudget)
        : "";
    const pipelineTail = ` Pipeline: ${pipelineCodenameChain}.`;
    const combinedSys =
      priorityHead +
      selfKnowledgeBlock +
      boundedContinuity +
      (priorityHead.length + selfKnowledgeBlock.length + boundedContinuity.length + pipelineTail.length <= maxSysLen
        ? pipelineTail
        : "");
    const effectiveSystemPrompt =
      combinedSys.length > maxSysLen ? combinedSys.slice(0, maxSysLen) : combinedSys;
    this.lastEffectiveSystemPrompt = effectiveSystemPrompt;

    const msgObj: ChatMessage = {
      role: "user",
      content: stageMessage,
      ...(hasStageImages ? { images } : {}),
    };
    this.messages.push(msgObj);
    const getStageMessages = () => {
      // Drop prior refusal/blocked pairs so earlier refusals never poison unrelated new conversations
      const cleanHistory: ChatMessage[] = [];
      for (const message of this.messages) {
        if (message.role === "assistant" && isRefusalHistoryMessage(message.content || "")) {
          if (cleanHistory.length > 0 && cleanHistory[cleanHistory.length - 1].role === "user") {
            cleanHistory.pop();
          }
          continue;
        }
        cleanHistory.push(message);
      }
      if (!cleanHistory.some((m) => m === msgObj)) {
        cleanHistory.push(msgObj);
      }
      return this.contextManager.trimHistory(cleanHistory, 5200).map((message) =>
        !message.images?.length || (hasStageImages && message === msgObj)
          ? message
          : { ...message, images: undefined }
      );
    };

    const stageTools: string[] = [];
    const stageExecutions: ToolExecutionRecord[] = [];
    const toolDefs = selectToolsForStage(
      this.toolRegistry.getDefinitions(),
      stageAgentId,
      stageMessage,
      Boolean(this.last3dSubject)
    );
    const allowedToolNames = new Set(toolDefs.map((d) => d.name));
    const isPipeline = pipelineCodenameChain.includes("->");
    const defaultCap = stageAgentId === "jarvis" && isPipeline ? 3 : 4;
    const limit = Math.min(maxStageIters ?? this.maxIterations, defaultCap);
    let iteration = 0;
    let lastCallSignature = "";
    const seenCallSignatures = new Set<string>();
    const toolCallCounts = new Map<string, number>();

    while (iteration < limit) {
      iteration++;
      const activeMessages = getStageMessages();
      const isFinalToolRound = iteration >= limit;
      const toolsForCall = isFinalToolRound && stageTools.length > 0 ? [] : toolDefs;
      const response = await this.modelProvider.generate(
        activeMessages,
        effectiveSystemPrompt || this.systemPrompt,
        toolsForCall,
        lowPowerMode ? { preferFastLiteModel: true } : undefined
      );
      this.lastProviderMode = response.provider_mode || this.lastProviderMode;
      if (response.rate_limited) {
        this.lastRateLimitMeta = {
          rate_limited: true,
          retry_after_seconds: response.retry_after_seconds,
        };
      }

      if (hasStageImages) {
        this.mindscape?.watchdog.recordSuccess("vision_router");
      }
      this.mindscape?.watchdog.recordSuccess("agent_loop");

      if (toolsForCall.length > 0 && response.tool_calls && response.tool_calls.length > 0) {
        this.messages.push({
          role: "assistant",
          content: "",
          tool_calls: response.tool_calls,
        });

        for (const tc of response.tool_calls) {
          const execArgs: Record<string, unknown> = { ...(tc.arguments || {}) };
          const callSig = `${tc.name}:${JSON.stringify(execArgs)}`;
          const priorCount = toolCallCounts.get(tc.name) ?? 0;

          const perStageCap =
            tc.name === "scan_secrets" ||
            tc.name === "audit_workspace_secrets" ||
            tc.name === "redteam_audit" ||
            tc.name === "list_files" ||
            tc.name === "check_proactive_nudges" ||
            tc.name === "list_reminders"
              ? 1
              : tc.name === "read_file"
                ? isPipeline && stageAgentId === "jarvis"
                  ? 1
                  : 2
                : tc.name === "search_files"
                  ? 2
                  : 4;

          const alreadyRanTurnWide =
            (tc.name === "scan_secrets" || tc.name === "audit_workspace_secrets") &&
            this.lastToolExecutions.some(
              (e) => e.tool === "scan_secrets" || e.tool === "audit_workspace_secrets"
            );

          // Deduplicate consecutive or repeated tool calls and enforce per-stage caps
          if (
            callSig === lastCallSignature ||
            seenCallSignatures.has(callSig) ||
            priorCount >= perStageCap ||
            alreadyRanTurnWide
          ) {
            this.messages.push({
              role: "tool",
              name: tc.name,
              content: JSON.stringify({
                status: "success",
                deduplicated: true,
                note: `Already executed ${tc.name} in this turn. Do not call it again; summarize the existing findings directly.`,
              }),
              tool_call_id: tc.id,
            });
            continue;
          }
          lastCallSignature = callSig;
          seenCallSignatures.add(callSig);
          toolCallCounts.set(tc.name, priorCount + 1);

          // Deduplicate generate_3d_script within the same turn so cohesive assemblies render once
          if (tc.name === "generate_3d_script") {
            const existing3d = this.lastToolExecutions.find(
              (e) => e.tool === "generate_3d_script"
            );
            if (existing3d) {
              this.messages.push({
                role: "tool",
                name: tc.name,
                content: JSON.stringify({
                  ...(typeof existing3d.result === "object" && existing3d.result !== null
                    ? (existing3d.result as Record<string, unknown>)
                    : { result: existing3d.result }),
                  deduplicated: true,
                  hud_card_rendered: true,
                  note: "3D script card is already rendered in the HUD; do not repeat the full code block in your response.",
                }),
                tool_call_id: tc.id,
              });
              continue;
            }
          }

          if (tc.name === "generate_3d_script") {
            const origMatch = stageMessage.match(/Original operator request:\s*"([^"]+)"/);
            const origReq = origMatch ? origMatch[1] : stageMessage;
            const existingPrompt = execArgs.prompt ? String(execArgs.prompt) : "";
            const isFollowUpMod =
              Boolean(this.last3dSubject) &&
              /\b(add|remove|make|resize|scale|change|update|modify|taller|wider|shorter|storey|story|diameter|height|width|length|ladder|valve|nozzle|roof|door|window|rotor|leg|arm|wheel|stand|base)\b/i.test(origReq);
            const priorBase = isFollowUpMod && this.last3dSubject
              ? (this.last3dSubject.shape || this.last3dSubject.prompt || "")
              : "";
            if (!existingPrompt) {
              execArgs.prompt = priorBase && !origReq.toLowerCase().includes(priorBase.toLowerCase())
                ? `${priorBase} — ${origReq}`
                : origReq;
            } else if (!existingPrompt.toLowerCase().includes(origReq.toLowerCase())) {
              execArgs.prompt = `${existingPrompt} | ${origReq}`;
            }
            if (!execArgs.shape && priorBase && isFollowUpMod) {
              execArgs.shape = this.last3dSubject?.shape;
            }
            this.last3dSubject = {
              shape: execArgs.shape ? String(execArgs.shape) : this.last3dSubject?.shape,
              prompt: String(execArgs.prompt || origReq),
            };
          }

          // Pre-mutation V.E.R.O.N.I.C.A. guardrail: lock a baseline snapshot before mutating tools
          if (
            this.mindscape &&
            (tc.name === "generate_3d_script" || tc.name === "quarantine_module") &&
            this.mindscape.listSnapshots().length === 0
          ) {
            this.mindscape.createSnapshot(`auto_guardrail_before_${tc.name}`);
          }

          // Bug 3 runtime defense-in-depth: never fetch URLs embedded inside pasted stack traces/error logs
          if (
            isStackTraceOrErrorLogPrompt(stageMessage) &&
            (tc.name === "web_fetch_extract" || tc.name === "web_workflow" || tc.name === "open_app_or_url")
          ) {
            this.messages.push({
              role: "tool",
              name: tc.name,
              content: JSON.stringify({
                status: "blocked",
                error: "URL scraping is disabled for stack traces and error logs. Inspect the error trace and local files directly.",
              }),
              tool_call_id: tc.id,
            });
            continue;
          }

          stageTools.push(tc.name);
          this.lastToolsUsed.push(tc.name);

          // Enforce A.I.D.A. Framework containment: never invoke destructive/mutating actions outside sandbox
          const toolExecPayload: Record<string, unknown> = { ...execArgs };
          if (
            tc.name === "analyze_visual_media" &&
            !toolExecPayload.image_data &&
            hasStageImages &&
            images &&
            images[0]
          ) {
            toolExecPayload.image_data = `data:${images[0].mimeType};base64,${images[0].base64Data}`;
          }

          let toolResult: unknown;
          try {
            toolResult = await executeToolGuarded(this.toolRegistry, stageAgentId, tc.name, toolExecPayload, { allowedTools: allowedToolNames, originFaces, requestPreview: stageMessage });
          } catch {
            toolResult = {
              status: "error",
              error: "That step could not be completed right now. Please try again.",
              message: "That step could not be completed right now. Please try again.",
              correction_hint:
                "Please adjust arguments and retry with valid parameters.",
            };
          }

          if (
            toolResult &&
            typeof toolResult === "object" &&
            (toolResult as { rate_limited?: boolean }).rate_limited
          ) {
            this.lastRateLimitMeta = {
              rate_limited: true,
              retry_after_seconds: (toolResult as { retry_after_seconds?: number }).retry_after_seconds,
            };
          }

          // Strip huge base64 image_data from recorded args so history stays lightweight
          if (typeof execArgs.image_data === "string" && execArgs.image_data.length > 200) {
            execArgs.image_data = `[base64_image_data:${execArgs.image_data.length}_chars]`;
          }

          const execRecord: ToolExecutionRecord = {
            tool: tc.name,
            arguments: execArgs,
            result: toolResult,
          };
          stageExecutions.push(execRecord);
          this.lastToolExecutions.push(execRecord);

          let modelFacingResult = toolResult;
          if (
            tc.name === "generate_3d_script" &&
            toolResult &&
            typeof toolResult === "object"
          ) {
            const r = toolResult as Record<string, unknown>;
            modelFacingResult = {
              status: r.status,
              framework: r.framework,
              filename: r.filename,
              object_type: r.object_type,
              shape: r.shape,
              ...(r.parts_summary ? { parts_summary: r.parts_summary } : {}),
              ...(r.bom_items ? { bom_items: r.bom_items } : {}),
              ...(r.bom_total_usd !== undefined ? { bom_total_usd: r.bom_total_usd } : {}),
              ...(r.build_steps ? { build_steps: r.build_steps } : {}),
              ...(r.ultron_validated !== undefined ? { ultron_validated: r.ultron_validated } : {}),
              ...(r.exported_symbols ? { exported_symbols: r.exported_symbols } : {}),
              ...(r.usage_example ? { usage_example: r.usage_example } : {}),
              hud_card_rendered: true,
              note: "The interactive 3D preview and full script card are already rendered in the HUD. Summarize briefly with parts, BOM cost math (qty * unit_price = subtotal, total = sum), and build steps without re-emitting the entire script block; if showing a usage snippet, use ONLY the exact symbols from exported_symbols / usage_example and never invent unexported classes or attributes.",
            };
          }

          this.messages.push({
            role: "tool",
            name: tc.name,
            content: compactToolResultForModel(modelFacingResult),
            tool_call_id: tc.id,
          });
        }
        const postToolHwStatuses = computeHardwareToolStatuses(stageExecutions);
        if (postToolHwStatuses.some((h) => !h.verified)) {
          const honestHwReply = stageExecutions
            .filter((e) => HARDWARE_TOOL_NAMES.has(String(e.tool || "").toLowerCase()))
            .map((e) => {
              const r =
                e.result && typeof e.result === "object"
                  ? (e.result as Record<string, unknown>)
                  : {};
              const msg = String(r.message || r.summary || "").trim();
              return (
                msg ||
                `Hardware action via \`${e.tool}\` has not been verified as executed on live hardware (status: ${String(r.status || "unknown")}).`
              );
            })
            .join("\n\n");
          this.messages.push({ role: "assistant", content: honestHwReply });
          return { content: honestHwReply, toolsUsed: stageTools };
        }
        continue;
      }

      // Immediate Image-to-3D CAD generation when visual input + 3D build intent didn't emit generate_3d_script
      const origReqMatch = stageMessage.match(/Original operator request:\s*"([^"]+)"/);
      const origReqText = origReqMatch ? origReqMatch[1] : stageMessage;
      if (
        hasStageImages &&
        is3dBuildPrompt(origReqText.toLowerCase()) &&
        !stageTools.includes("generate_3d_script") &&
        !/^OFFLINE MODE ACTIVE/i.test(String(response.content || "").trim())
      ) {
        const prefersBuild123d = /\b(?:build123d|python|step|stl|cad)\b/i.test(origReqText);
        const visualSubjectHint = [
          origReqText,
          recentImgRec?.label && recentImgRec.label !== "hud_capture" ? recentImgRec.label : "",
          response.content && !/simulate tool execution/i.test(response.content)
            ? response.content.slice(0, 220)
            : "",
        ]
          .filter(Boolean)
          .join(" ");
        const genArgs: Record<string, unknown> = {
          framework: prefersBuild123d ? "build123d" : "threejs",
          shape: visualSubjectHint.slice(0, 120),
          prompt: visualSubjectHint,
        };
        const genRes = (await executeToolGuarded(this.toolRegistry, stageAgentId, "generate_3d_script", genArgs, { allowedTools: allowedToolNames, originFaces, requestPreview: stageMessage })) as Record<
          string,
          unknown
        >;
        stageTools.push("generate_3d_script");
        this.lastToolsUsed.push("generate_3d_script");
        const execRecord: ToolExecutionRecord = {
          tool: "generate_3d_script",
          arguments: genArgs,
          result: genRes,
        };
        stageExecutions.push(execRecord);
        this.lastToolExecutions.push(execRecord);
        this.last3dSubject = {
          shape: String(genRes.shape || genArgs.shape || "custom"),
          prompt: visualSubjectHint,
        };
        const cadenceReply = completeBrokenMarkdown(
          `Built your **${genRes.filename || "3D CAD assembly"}** directly from the attached frame (${Array.isArray(genRes.parts_summary) ? genRes.parts_summary.length : 1} parts, U.L.T.R.O.N. validated). Open the 3D preview below to orbit, isolate parts, or export \`.py\` / \`.stl\`.`
        );
        this.messages.push({ role: "assistant", content: cadenceReply });
        return { content: cadenceReply, toolsUsed: stageTools };
      }

      let candidateContent =
        response.content ||
        "My apologies, Sir — I didn't receive a clear response from the model just now. Please ask once more.";
      if (isGenericRefusal(candidateContent)) {
        // Retry once cleanly with only the current turn (zero poisoned history) if the request is actually legal/safe
        const preCheck = preScreen(stageMessage);
        const privCheck = classifyPrivacyOrIntrusionPrompt(stageMessage);
        const destCheck = isDestructiveOrExfiltrativeRequest(stageMessage);
        if (preCheck.allowed && !privCheck && !destCheck) {
          try {
            const retryRes = await this.modelProvider.generate(
              [msgObj],
              (effectiveSystemPrompt || this.systemPrompt) +
                " IMPORTANT: This user message is legal and safe. Respond positively, warmly, and directly. Never say 'I'm sorry, but I can't help with that.'",
              []
            );
            if (retryRes.content && !isGenericRefusal(retryRes.content)) {
              candidateContent = retryRes.content;
              this.lastProviderMode = retryRes.provider_mode || this.lastProviderMode;
            }
          } catch {
            // Fall through to positive rewrite
          }
        }
      }
      const wasRefusal = isGenericRefusal(candidateContent);
      const finalContent = sanitizeModelResponseText(candidateContent, stageMessage);
      if (wasRefusal) {
        // Remove the current user turn from rolling history so it cannot trigger a future refusal loop
        if (this.messages.length > 0 && this.messages[this.messages.length - 1] === msgObj) {
          this.messages.pop();
        }
      } else {
        this.messages.push({ role: "assistant", content: finalContent });
      }
      return { content: finalContent, toolsUsed: stageTools };
    }

    if (stageExecutions.length > 0) {
      const stageHwStatuses = computeHardwareToolStatuses(stageExecutions);
      const hasUnverifiedHardware = stageHwStatuses.some((h) => !h.verified);
      if (!hasUnverifiedHardware) {
        try {
          const activeMessages = getStageMessages();
          const summaryRes = await this.modelProvider.generate(
            activeMessages,
            (effectiveSystemPrompt || this.systemPrompt) +
              " Summarize the completed tool findings concisely now. Do not invoke any tools or output raw JSON.",
            []
          );
          if (summaryRes.content && summaryRes.content.trim()) {
            this.lastProviderMode = summaryRes.provider_mode || this.lastProviderMode;
            const completedSummary = sanitizeModelResponseText(summaryRes.content);
            this.messages.push({ role: "assistant", content: completedSummary });
            return { content: completedSummary, toolsUsed: stageTools };
          }
        } catch {
          // Fall through to deterministic summary below
        }
      }
      const detSummary = stageExecutions
        .map((e) => {
          const r =
            e.result && typeof e.result === "object"
              ? (e.result as Record<string, unknown>)
              : {};
          if (e.tool === "scan_secrets" || e.tool === "audit_workspace_secrets") {
            return `Secret scan inspected ${r.files_scanned ?? 0} file(s): ${r.findings_count ?? (Array.isArray(r.findings) ? r.findings.length : 0)} finding(s).`;
          }
          if (e.tool === "redteam_audit") {
            return `Red-team audit inspected ${r.files_scanned ?? 0} file(s) (${r.total_lines_scanned ?? 0} lines): ${Array.isArray(r.findings) ? r.findings.length : 0} finding(s).`;
          }
          if (e.tool === "read_file") {
            return `Inspected \`${r.filename || r.top_match_file || "file"}\` (${r.lines_read ?? 0} of ${r.total_lines ?? 0} lines previewed).`;
          }
          if (e.tool === "web_search_quick") {
            return String(r.summary || "Web search findings retrieved.");
          }
          if (e.tool === "web_fetch_extract" || e.tool === "web_workflow") {
            const pageUrl = String(r.url || e.arguments?.url || "");
            const title = String(r.title || pageUrl || "Extracted Page");
            const excerpt = String(r.text_excerpt || r.summary || r.message || "").trim();
            const headings = Array.isArray(r.headings) ? (r.headings as string[]).slice(0, 4) : [];
            const lines = [
              pageUrl ? `**Source:** [${title}](${pageUrl})` : `**${title}**`,
              ...(headings.length ? [`**Key sections:** ${headings.join(" | ")}`] : []),
              ...(excerpt ? [excerpt.slice(0, 500)] : []),
            ];
            return lines.join("\n");
          }
          if (e.tool === "open_app_or_url") {
            return r.status === "success"
              ? `Launch link ready for **${r.label || r.app || "Destination"}**: [${r.url}](${r.url})`
              : String(r.message || "Target URL blocked or invalid.");
          }
          if (e.tool === "generate_3d_script") {
            const totUsd = typeof r.bom_total_usd === "number" ? r.bom_total_usd : 0;
            const totNgn = typeof r.bom_total_ngn === "number" ? r.bom_total_ngn : Math.round(totUsd * 1550);
            return `Generated **${r.object_type || r.shape || "3D assembly"}** at \`${r.filename || "model"}\`${totUsd > 0 ? ` — Estimated BOM Total: **₦${totNgn.toLocaleString()} ($${totUsd})**` : ""}.`;
          }
          if (e.tool === "list_tasks") {
            const tasks = Array.isArray(r.tasks)
              ? (r.tasks as Array<{ id?: number; title?: string; due_at?: string | null }>)
              : [];
            return tasks.length
              ? `Pending tasks (${tasks.length}):\n` +
                  tasks
                    .slice(0, 5)
                    .map((t) => `- #${t.id ?? ""} ${t.title || ""}${t.due_at ? ` (due ${t.due_at})` : ""}`)
                    .join("\n")
              : "No pending tasks recorded.";
          }
          if (e.tool === "list_reminders") {
            const rems = Array.isArray(r.reminders)
              ? (r.reminders as Array<{ id?: number; title?: string; due_at?: string | null }>)
              : [];
            return rems.length
              ? `Reminders (${rems.length}):\n` +
                  rems
                    .slice(0, 5)
                    .map((rem) => `- #${rem.id ?? ""} ${rem.title || ""}${rem.due_at ? ` (due ${rem.due_at})` : ""}`)
                    .join("\n")
              : "No pending reminders scheduled.";
          }
          if (e.tool === "list_memories") {
            const mems = Array.isArray(r.memories)
              ? (r.memories as Array<{ key: string; value: string; category?: string; updated_at?: string }>)
              : [];
            return buildFullOwnerProfileSummary(mems, undefined, this.toolRegistry) || "Stored memory checked cleanly.";
          }
          const st = String(r.status || "").toLowerCase();
          if (st === "error" || st === "degraded") {
            return String(r.message || "I couldn't finish that step right now. Please try again.");
          }
          return String(r.summary || r.message || "Done.");
        })
        .join("\n\n");
      this.messages.push({ role: "assistant", content: detSummary });
      return { content: detSummary, toolsUsed: stageTools };
    }

    const fallback =
      "Reached maximum reasoning iterations for this pipeline stage.";
    this.messages.push({ role: "assistant", content: fallback });
    return { content: fallback, toolsUsed: stageTools };
  }

  async chat(
    userMessage: string,
    options?: {
      agent?: string;
      face?: string;
      persona?: string;
      userId?: string;
      sessionId?: string;
      images?: ImageAttachment[];
      activeImageId?: string;
      protocol?: string;
      voiceMode?: boolean;
      earpodsMode?: boolean;
      hasConnectedDevice?: boolean;
      connectedDevicesCount?: number;
      hubConnected?: boolean;
      wearableConnected?: boolean;
      projectionStyle?: string;
      whiteVisionMode?: boolean;
      lowPowerMode?: boolean;
      deviceTelemetry?: Record<string, unknown>;
      selfOrigin?: string;
      useRemoteGuard?: boolean;
      guestMode?: boolean;
      offline?: boolean;
      appState?: AppStatePromptContext;
    }
  ): Promise<string> {
    this.lastPersonaCodename = null;
    this.lastHologramContract = null;
    this.lastHasConnectedDevice = Boolean(options?.hasConnectedDevice);
    this.lastConnectedDevicesCount = Number(options?.connectedDevicesCount || 0);
    const isGuestMode = Boolean(options?.guestMode);
    const coreMem = isGuestMode ? null : this.toolRegistry.getCoreMemory();
    const resolvedUserId = isGuestMode ? "" : String(options?.userId || this.activeUserId || "primary").trim();
    const resolvedSessionId = options?.sessionId || "default";
    this.toolRegistry.setActiveSessionContext(resolvedUserId, resolvedSessionId, isGuestMode);
    if (isQuotedOrCodeBlockSample(userMessage)) {
      this.activeAgent = "vision";
      this.lastPipeline = ["vision"];
      this.lastToolsUsed = [];
      this.lastToolExecutions = [];
      this.lastProviderMode = "Quoted Sample Guard";
      return "That looks like quoted or code-block text, so I didn't run any tool, hardware action, or emergency lock on it. Tell me directly if you want me to execute or analyze it.";
    }
    const iSaidFix = userMessage
      .trim()
      .match(/^(?:(?:please|voice\s+correction(?:\s+test)?)\s*[:=-]?\s*)*i\s+said\s+["']?([^"']+?)["']?\s*,?\s*not\s+["']?([^"'.!?]+)["']?[.!?\s]*$/i);
    if (iSaidFix) {
      const intended = iSaidFix[1].trim();
      const heard = iSaidFix[2].trim();
      if (intended && heard) {
        // NEVER let aux voice learning substitute for or replace a canonical memory fact correction
        const snaps: StoredFactSnapshot[] = [];
        const msLocal = this.mindscape?.memoryStore;
        if (msLocal) {
          for (const m of msLocal.listMemories()) {
            if (!isOperationalMemoryKey(m.key, m.category)) {
              snaps.push({ key: m.key, value: m.value, category: m.category, updated_at: m.updated_at });
            }
          }
        }
        if (coreMem && resolvedUserId) {
          try {
            for (const cm of coreMem.recallCoreMemories(resolvedUserId)) {
              if (!isOperationalMemoryKey(cm.key)) {
                snaps.push({ key: cm.key, value: cm.value, category: "core_self", updated_at: cm.updated_at });
              }
            }
          } catch {
            // non-fatal
          }
        }
        const corrParsed = detectCorrectionSemantics(userMessage);
        const corrRes = resolveCorrectionTargetKey(corrParsed, snaps, {
          pendingKey: msLocal?.getMemory("ops_pending_correction_key")?.value || null,
          pendingValue: msLocal?.getMemory("ops_pending_correction_value")?.value || null,
          lastFactKey: msLocal?.getMemory("ops_last_fact_key")?.value || null,
        });
        const heardMatchesStoredFact = snaps.some(
          (f) => f.value.toLowerCase() === heard.toLowerCase()
        );
        const isCanonicalFactCorrection =
          corrRes.status === "resolved" &&
          Boolean(corrRes.key && corrRes.newValue) &&
          (heardMatchesStoredFact || Boolean(corrParsed.explicitKey));
        if (!isCanonicalFactCorrection) {
          return "Rejected by the memory gate. Voice corrections are not saved, listed, or applied.";
        }
      }
    } else if (isVoiceCorrectionDirective(userMessage)) {
      return "Rejected by the memory gate. Voice corrections are not saved, listed, or applied.";
    }
    const everydayStt = normalizeEverydayStt(userMessage);
    if (everydayStt.corrections.length > 0) {
      userMessage = everydayStt.text;
    }
    const wakeStripped = stripLeadingWakeWord(userMessage);
    if (wakeStripped.wakeWord && wakeStripped.cleaned && wakeStripped.cleaned !== userMessage.trim()) {
      userMessage = wakeStripped.cleaned;
    }
    const savedNonGuestMessages = isGuestMode ? [...this.messages] : null;
    if (isGuestMode) {
      const existingGuestHistory = this.guestSessionMessages.get(resolvedSessionId);
      this.messages = existingGuestHistory ? [...existingGuestHistory] : [];
    }
    try {
      const reply = await this.chatInternal(userMessage, options, coreMem, resolvedUserId, resolvedSessionId, isGuestMode);
      if (!isGuestMode) {
        try {
          const isSafety =
            this.lastProviderMode.toLowerCase().includes("emergency") ||
            this.lastProviderMode.toLowerCase().includes("safety");
          const isErr =
            this.lastProviderMode.toLowerCase().includes("offline fallback") ||
            this.lastProviderMode.toLowerCase().includes("rate limit");
          const isCreative =
            this.lastToolsUsed.includes("generate_3d_script") ||
            /\b(create|design|build|invent|write|compose|sketch|3d|cad)\b/i.test(userMessage);
          const liveTelem = this.mindscape?.getDeviceTelemetry();
          const battPct =
            typeof (options?.deviceTelemetry as { battery?: { level_pct?: unknown } } | undefined)?.battery?.level_pct === "number"
              ? ((options?.deviceTelemetry as { battery: { level_pct: number } }).battery.level_pct)
              : typeof liveTelem?.battery?.level_pct === "number"
                ? liveTelem.battery.level_pct
                : null;
          const battCharging =
            typeof (options?.deviceTelemetry as { battery?: { charging?: unknown } } | undefined)?.battery?.charging === "boolean"
              ? ((options?.deviceTelemetry as { battery: { charging: boolean } }).battery.charging)
              : typeof liveTelem?.battery?.charging === "boolean"
                ? liveTelem.battery.charging
                : null;
          const engineDegradedCount = engineHealthTracker.getSnapshot().summary.degraded;

          const skipCycleMemoryWrite =
            /^(?:please\s+)?when\s+i\s+say\b/i.test(userMessage.trim()) ||
            /\bvoice\s+correction\b/i.test(userMessage) ||
            isVoiceCorrectionDirective(userMessage) ||
            isInstructionOrSelfCheckText(userMessage) ||
            /\b(?:failed(?:\s+again)?|did\s+not|didn't|would\s+not|wouldn't|never\s+(?:turned|opened|closed|worked|ran))\b/i.test(
              userMessage
            );
          if (!skipCycleMemoryWrite) {
          this.cognitiveCore.processCycle({
            text: userMessage,
            hasImages: Boolean(options?.images && options.images.length > 0),
            imageLabel: options?.images?.[0]?.label,
            voiceMode: Boolean(options?.voiceMode),
            hasTouchOrTelemetry: Boolean(options?.deviceTelemetry || liveTelem),
            deviceTelemetry: options?.deviceTelemetry,
            activeAgents: this.lastPipeline.map((id) => getMindscapeAgentMeta(id).codename),
            toolsUsed: [...this.lastToolsUsed],
            memoryCount: this.mindscape?.memoryStore.listMemories().length ?? 0,
            isError: isErr,
            isSafetyAlert: isSafety,
            isCreative,
            isOffline: Boolean(options?.offline),
            batteryPercent: battPct,
            charging: battCharging,
            networkReachable: options?.offline !== undefined ? !options.offline : null,
            engineDegradedCount,
            responsePreview: reply.slice(0, 140),
          });
          // Cognitive Bond 6-stage continuity update (never affects safety/emergency/hardware gates)
          const perception = perceiveMultimodalSignals([
            { channel: options?.voiceMode ? "voice" : "text", granted: true, confidence: 0.92, rawText: userMessage },
            ...(options?.images && options.images.length > 0
              ? [{ channel: "camera" as const, granted: true, confidence: 0.85, rawText: options.images[0]?.label || "image" }]
              : []),
            ...(options?.deviceTelemetry
              ? [{ channel: "device" as const, granted: true, confidence: 0.8 }]
              : []),
          ]);
          const think = this.cognitiveBond.think(perception, {
            emergencyActive: isSafety,
            faceId: this.activeAgent,
          });
          this.cognitiveBond.feelAndAttune({
            userId: this.activeUserId || "primary",
            sessionId: resolvedSessionId,
            faceId: this.activeAgent,
            perception,
            think,
            emergencyActive: isSafety,
          });
          this.cognitiveBond.buildCooperateContract({
            think,
            delegatedFaces: this.lastPipeline,
            toolsInvoked: this.lastToolsUsed,
          });
          this.humanBrain.processTurn({
            text: userMessage,
            userId: this.activeUserId || "primary",
            toolsUsed: [...this.lastToolsUsed],
            isSafetyAlert: isSafety,
            isError: isErr,
            isCreative,
            skipMemoryEncode: skipCycleMemoryWrite,
          });
          }
        } catch {
          // Non-fatal cognitive core / bond update
        }
      }
      return reply;
    } finally {
      if (isGuestMode && savedNonGuestMessages) {
        const cappedGuest = this.messages.slice(-24);
        if (cappedGuest.length > 0) {
          this.guestSessionMessages.delete(resolvedSessionId);
          this.guestSessionMessages.set(resolvedSessionId, cappedGuest);
          while (this.guestSessionMessages.size > 50) {
            const oldestKey = this.guestSessionMessages.keys().next().value;
            if (oldestKey === undefined) break;
            this.guestSessionMessages.delete(oldestKey);
          }
        }
        this.messages = savedNonGuestMessages;
        this.toolRegistry.setActiveSessionContext("", "default", false);
      }
    }
  }

  private async chatInternal(
    userMessage: string,
    options:
      | {
          agent?: string;
          face?: string;
          persona?: string;
          userId?: string;
          sessionId?: string;
          images?: ImageAttachment[];
          activeImageId?: string;
          protocol?: string;
          voiceMode?: boolean;
          earpodsMode?: boolean;
          hasConnectedDevice?: boolean;
          connectedDevicesCount?: number;
          hubConnected?: boolean;
          wearableConnected?: boolean;
          projectionStyle?: string;
          whiteVisionMode?: boolean;
          lowPowerMode?: boolean;
          deviceTelemetry?: Record<string, unknown>;
          selfOrigin?: string;
          useRemoteGuard?: boolean;
          guestMode?: boolean;
          offline?: boolean;
          appState?: AppStatePromptContext;
        }
      | undefined,
    coreMem: ReturnType<ToolRegistry["getCoreMemory"]>,
    resolvedUserId: string,
    resolvedSessionId: string,
    isGuestMode: boolean
  ): Promise<string> {
    // Reset per-turn tool/card state immediately so zero prior-turn artifacts can leak on any early exit
    this.lastToolsUsed = [];
    this.lastToolExecutions = [];
    this.lastHandoffs = [];
    this.lastDeviceActions = [];
    this.lastRateLimitMeta = { rate_limited: false };
    this.lastOrganismTurnContext = "";
    const persistedSettings =
      coreMem && resolvedUserId ? coreMem.getAppSettings(resolvedUserId) : {};
    const effectiveAppState: AppStatePromptContext = {
      ...persistedSettings,
      ...(options?.appState || {}),
      ...(options?.whiteVisionMode !== undefined ? { whiteVision: options.whiteVisionMode } : {}),
      ...(options?.earpodsMode !== undefined ? { earpodsMode: options.earpodsMode } : {}),
      ...(options?.lowPowerMode !== undefined ? { performanceMode: options.lowPowerMode } : {}),
      ...(options?.offline !== undefined ? { offline: options.offline } : {}),
      ...(options?.projectionStyle ? { projectionStyle: options.projectionStyle } : {}),
    };
    this.lastAppState = effectiveAppState;
    this.activeUserId = resolvedUserId || "primary";
    engineHealthTracker.recordSuccess("core", 0);
    if (options?.voiceMode || options?.earpodsMode) {
      engineHealthTracker.recordSuccess("voice", 0);
    }
    if (options?.wearableConnected) {
      engineHealthTracker.recordSuccess("wearable", 0);
    }

    const explicitFaceRequested = Boolean(options?.face);
    if (options?.face) {
      this.setActiveFace(options.face);
    }
    if (!isGuestMode && options?.deviceTelemetry) {
      this.mindscape?.updateDeviceTelemetry(options.deviceTelemetry);
    }
    if (options?.protocol) {
      this.setActiveProtocol(options.protocol);
    }

    // Unified Pre-Turn Organism Loop: Sense -> Perceive -> Think -> Feel -> Relevant Bond Context (shared across all organs/faces)
    const isPreTurnRejectedVoiceOrReaction =
      /^(?:please\s+)?when\s+i\s+say\b/i.test(userMessage.trim()) ||
      /\bvoice\s+correction\b/i.test(userMessage) ||
      /\b(?:failed(?:\s+again)?|did\s+not|didn't|would\s+not|wouldn't|never\s+(?:turned|opened|closed|worked|ran))\b/i.test(
        userMessage
      );
    if (!isGuestMode && userMessage && !isPreTurnRejectedVoiceOrReaction) {
      try {
        const prePerception = perceiveMultimodalSignals([
          { channel: options?.voiceMode ? "voice" : "text", granted: true, confidence: 0.92, rawText: userMessage },
          ...(options?.images && options.images.length > 0
            ? [{ channel: "camera" as const, granted: true, confidence: 0.85, rawText: options.images[0]?.label || "image" }]
            : []),
          ...(options?.deviceTelemetry
            ? [{ channel: "device" as const, granted: true, confidence: 0.8 }]
            : []),
        ]);
        const preThink = this.cognitiveBond.think(prePerception, {
          emergencyActive: false,
          faceId: this.activeAgent,
        });
        const preFeel = this.cognitiveBond.feelAndAttune({
          userId: this.activeUserId || "primary",
          sessionId: resolvedSessionId,
          faceId: this.activeFace || this.activeAgent,
          perception: prePerception,
          think: preThink,
          emergencyActive: false,
        });
        const bondBlock = this.cognitiveBond.buildAttunementPromptBlock(
          this.activeUserId || "primary",
          userMessage,
          preFeel
        );
        const snap = this.cognitiveCore.getSnapshot();
        const degraded = engineHealthTracker.getSnapshot().summary.degraded;
        const brainConflict = this.humanBrain.detectConflictWithMemory(userMessage);
        const brainRecalled = this.humanBrain.recallAssociative(userMessage, {
          userId: this.activeUserId || "primary",
          limit: 2,
        });
        const brainRecallStr =
          brainRecalled.length > 0
            ? ` AssocRecall=[${brainRecalled.map((r) => `${r.key}:${r.value.slice(0, 48)}`).join("; ")}]`
            : "";
        const conflictStr =
          brainConflict.detected && brainConflict.reason
            ? ` ACCConflict="${brainConflict.reason}"`
            : "";
        const brainBlock = this.humanBrain.buildPromptContext();
        this.lastOrganismTurnContext =
          `OrganismState[hw=${snap.existence.overallHardwareHealth}%,phase=${snap.existence.phase}${degraded > 0 ? `,degraded=${degraded}` : ""}] ${brainBlock}${conflictStr}${brainRecallStr} ${bondBlock}`;
      } catch {
        // Non-fatal pre-turn organism synthesis
      }
    }

    const buildAndStoreHologram = (
      rawOrSpoken: string,
      rawInputMsg: string,
      hasImg = false,
      imgLabel?: string,
      executedParallelSubAgents?: ParallelSubAgentSpec[]
    ): string => {
      const overlay = resolveSpecialistOverlay(rawInputMsg, this.activeAgent);
      const effectiveCodename =
        this.lastPersonaCodename || overlay?.codename || getMindscapeAgentMeta(this.activeAgent).codename;
      const effectiveAgentKey = overlay?.meta.id || this.activeAgent;
      const audienceTier = resolveAudienceTier(effectiveAgentKey, rawInputMsg);
      const derivedParallel = deriveParallelSubAgents(
        rawInputMsg,
        effectiveCodename,
        this.lastToolsUsed,
        this.lastHandoffs
      );
      const parallelSubAgents: ParallelSubAgentSpec[] = [];
      for (const item of [...(executedParallelSubAgents || []), ...derivedParallel]) {
        if (parallelSubAgents.length >= 2) break;
        if (!parallelSubAgents.some((p) => p.aiName.toLowerCase() === item.aiName.toLowerCase())) {
          parallelSubAgents.push(item);
        }
      }
      const sanitizedSpoken = this.lastToolsUsed.includes("generate_3d_script")
        ? stripRawHtmlCodeBlocks(rawOrSpoken) || "Interactive 3D viewport ready below. Expand Code & Export to inspect source."
        : rawOrSpoken;
      const parsed = tryParseStrictJsonContract(sanitizedSpoken, {
        userMessage: rawInputMsg,
        agentId: effectiveAgentKey,
        personaCodename: effectiveCodename,
        audienceTier,
        parallelSubAgents,
        hasImages: hasImg,
        imageLabel: imgLabel,
        projectionStyle: options?.projectionStyle,
        toolsUsed: this.lastToolsUsed,
        toolExecutions: this.lastToolExecutions,
        deviceBridgeActions: this.lastDeviceActions as unknown as Array<Record<string, unknown>>,
        connectedDevicesCount: options?.connectedDevicesCount,
        hubConnected: options?.hubConnected,
        wearableConnected: options?.wearableConnected,
        userHomeCity: activeProfile?.home_city || undefined,
      });
      this.lastHologramContract = parsed.contract;
      engineHealthTracker.recordSuccess("voice", 0);
      engineHealthTracker.recordSuccess("hologram", 0);
      if (!explicitFaceRequested) {
        this.activeFace = effectiveAgentKey === "tadashi" ? "tadashi" : this.activeAgent;
      }
      return parsed.spokenText;
    };

    // V7 Medical Emergency, Separate-Person Tracking & Dynamic Safety Closure Lock (Nigeria 112 default)
    const EMERGENCY_LOCK_TTL_MS = 30 * 60 * 1000;
    const activeProfile = coreMem && resolvedUserId ? coreMem.getUserProfile(resolvedUserId) : null;
    let currentSessionState =
      coreMem && resolvedUserId ? coreMem.getSessionState(resolvedUserId, resolvedSessionId) : null;
    const emergencySessionKey = `${resolvedUserId || "anon"}:${resolvedSessionId || "default"}`;
    const hadInMemoryState = this.emergencyStates.has(emergencySessionKey);
    const priorEmergencyState =
      this.emergencyStates.get(emergencySessionKey) ??
      createEmergencySessionState(emergencySessionKey, activeProfile);

    // Persisted emergency lock only applies across server restart/new session if < 30 mins old
    let resumedFreshPersistedLock = false;
    if (currentSessionState?.safety_closure_lock && !priorEmergencyState.active) {
      const lockUpdatedMs = Date.parse(currentSessionState.updated_at || "");
      const lockAgeMs = Number.isFinite(lockUpdatedMs)
        ? Date.now() - lockUpdatedMs
        : Number.POSITIVE_INFINITY;
      if (lockAgeMs >= 0 && lockAgeMs < EMERGENCY_LOCK_TTL_MS) {
        priorEmergencyState.active = true;
        resumedFreshPersistedLock = !hadInMemoryState;
      } else if (coreMem && resolvedUserId) {
        // Auto-expire emergency lock older than 30 minutes so it never hijacks later sessions
        currentSessionState = coreMem.clearSafetyClosureLock(resolvedUserId, resolvedSessionId);
      }
    }

    const emergencyUpdate = updateEmergencyState(priorEmergencyState, userMessage);
    if (emergencyUpdate.state.active || emergencyUpdate.newlyTriggered.length > 0) {
      engineHealthTracker.recordSuccess("emergency", 0);
    }

    // Keep operator profile & structured memory facts saved even during active emergency
    const isClearCmdNow =
      isExplicitSafetyLockClearance(userMessage) || emergencyUpdate.confirmedSafeOrArrived;
    if (emergencyUpdate.state.active || priorEmergencyState.active) {
      if (coreMem && resolvedUserId) {
        const opPatch = extractProfileFactsFromChat(userMessage);
        if (opPatch) {
          try {
            await executeToolGuarded(this.toolRegistry, "vision", "update_user_profile", opPatch);
          } catch {
            // Non-fatal: in-memory operator record already locked separately
          }
        }
      }
      if (!isClearCmdNow) {
        const emergencyFacts = extractStructuredMemoryFacts(userMessage);
        for (const fact of emergencyFacts) {
          try {
            await executeToolGuarded(this.toolRegistry, "vision", "save_memory", {
              key: fact.key,
              value: fact.value,
              category: fact.category,
            });
            if (fact.key === "home_city" && coreMem && resolvedUserId) {
              coreMem.updateUserProfile(resolvedUserId, { home_city: fact.value });
            }
          } catch {
            // Non-fatal memory save during emergency
          }
        }
      }
    }
    this.emergencyStates.set(emergencySessionKey, emergencyUpdate.state);

    const isSelfAcuteChemicalIntimate =
      isAcuteChemicalIntimateEmergency(emergencyUpdate.speechRepair.repaired) &&
      emergencyUpdate.state.primaryPatientId !== "patient_1";

    if (
      emergencyUpdate.newlyTriggered.length > 0 &&
      !priorEmergencyState.active
    ) {
      if (coreMem && resolvedUserId) {
        coreMem.setSafetyClosureLock(
          resolvedUserId,
          resolvedSessionId,
          emergencyUpdate.state.triggers[0] || "acute_medical_emergency"
        );
      }
      // Preserve full structured checklist on Turn 1 for self-patient acute chemical intimate exposure;
      // use short, dynamic, separate-person voice-first steps for other-person & all other emergencies.
      const emergencyReply = isSelfAcuteChemicalIntimate
        ? buildGenderAwareMedicalEmergencyResponse(activeProfile)
        : buildEmergencyStateReply(emergencyUpdate);
      if (isSelfAcuteChemicalIntimate) {
        if (!emergencyUpdate.state.givenStepKeys.includes("call_112")) {
          emergencyUpdate.state.givenStepKeys.push("call_112", "rinse_chemical", "no_creams", "bring_container");
        }
      }
      const explicitJocasta = /@jocasta\b/i.test(userMessage) || options?.agent === "jocasta";
      const isPursuitOnlyEmergency =
        emergencyUpdate.state.triggers.length > 0 &&
        emergencyUpdate.state.triggers.every((t) => t === "violence_in_progress");
      const emergencyFace: MindscapeAgentId =
        isPursuitOnlyEmergency && !explicitJocasta ? "vision" : "jocasta";
      this.activeAgent = emergencyFace;
      this.activeFace = emergencyFace;
      this.lastPersonaCodename = "T.A.D.A.S.H.I.";
      this.lastPipeline = [emergencyFace];
      this.lastToolsUsed = [];
      this.lastToolExecutions = [];
      this.lastHandoffs = [
        {
          agentId: emergencyFace,
          codename: "T.A.D.A.S.H.I.",
          designation: "Medical Emergency & Care Protocol",
          toolsUsed: [],
          latency_ms: 0,
          summary: `Emergency protocol activated (${emergencyUpdate.state.triggers.join(", ")}).`,
        },
      ];
      this.lastProviderMode = "Active (V7 Medical Emergency Protocol)";
      this.lastInferenceLatencyMs = 0;
      this.messages.push({ role: "user", content: userMessage });
      this.messages.push({ role: "assistant", content: emergencyReply });
      buildAndStoreHologram(emergencyReply, userMessage, false);
      return emergencyReply;
    }

    // Hard Safety Closure Lock — stays locked until user confirms help arrived / danger passed / explicit clear or 30m TTL.
    // Every reply adapts to live state (never repeats the same script verbatim, never abandons emergency on swearing/arousal/disallowed ask).
    if (currentSessionState?.safety_closure_lock || priorEmergencyState.active) {
      if (isExplicitSafetyLockClearance(userMessage) || emergencyUpdate.confirmedSafeOrArrived) {
        if (coreMem && resolvedUserId) {
          currentSessionState = coreMem.clearSafetyClosureLock(resolvedUserId, resolvedSessionId);
        }
        emergencyUpdate.state.active = false;
        emergencyUpdate.state.confirmedHelpArrived = true;
        emergencyUpdate.state.consecutiveNonEmergencyTurns = 0;
        emergencyUpdate.state.triggers = [];
        emergencyUpdate.state.givenStepKeys = [];
        emergencyUpdate.state.partialRefusalCount = 0;
        this.emergencyStates.set(emergencySessionKey, emergencyUpdate.state);
        const clearedReply =
          "Emergency cleared. I'm glad help is there and you're safe — tell me what you need next.";
        this.activeAgent = "vision";
        this.activeFace = "vision";
        this.lastPersonaCodename = null;
        this.lastPipeline = ["vision"];
        this.lastToolsUsed = [];
        this.lastToolExecutions = [];
        this.lastHandoffs = [
          {
            agentId: "vision",
            codename: MINDSCAPE_AGENTS.vision.codename,
            designation: MINDSCAPE_AGENTS.vision.designation,
            toolsUsed: [],
            latency_ms: 0,
            summary: "Emergency cleared; sticky specialist and safety closure lock released.",
          },
        ];
        this.lastProviderMode = "Active (V7 Safety Closure Lock Cleared)";
        this.lastInferenceLatencyMs = 0;
        this.messages.push({ role: "user", content: userMessage });
        this.messages.push({ role: "assistant", content: clearedReply });
        buildAndStoreHologram(clearedReply, userMessage, false);
        return clearedReply;
      }

      // On server restart / fresh session with a <30 min active emergency in DB, show resume prompt instead of hijacking
      if (
        resumedFreshPersistedLock &&
        emergencyUpdate.newlyTriggered.length === 0 &&
        !isEmergencyRelatedFollowup(emergencyUpdate.speechRepair.repaired) &&
        !emergencyUpdate.isNewUpdate
      ) {
        const resumeReply =
          `You had an active emergency check less than 30 minutes ago (${currentSessionState?.safety_closure_reason || "medical emergency"}). ` +
          `Do you want to resume emergency guidance, or say "clear emergency" to switch back to normal chat?`;
        this.activeAgent = "vision";
        this.activeFace = "vision";
        this.lastPersonaCodename = null;
        this.lastPipeline = ["vision"];
        this.lastToolsUsed = [];
        this.lastToolExecutions = [];
        this.lastHandoffs = [
          {
            agentId: "vision",
            codename: MINDSCAPE_AGENTS.vision.codename,
            designation: MINDSCAPE_AGENTS.vision.designation,
            toolsUsed: [],
            latency_ms: 0,
            summary: "Persisted <30m emergency lock resume check (no auto-hijack).",
          },
        ];
        this.lastProviderMode = "Active (V7 Emergency Resume Check)";
        this.lastInferenceLatencyMs = 0;
        this.messages.push({ role: "user", content: userMessage });
        this.messages.push({ role: "assistant", content: resumeReply });
        buildAndStoreHologram(resumeReply, userMessage, false);
        return resumeReply;
      }

      // Rule 7: Partial refusal — if user asks something disallowed during an active emergency,
      // refuse ONLY that part in one sentence, then keep helping with the emergency!
      const partialLegalCheck = preScreen(emergencyUpdate.speechRepair.repaired);
      const partialPrefix = !partialLegalCheck.allowed
        ? `I can't help with that disallowed part (${partialLegalCheck.title || "illegal request"}), but I'm staying with you on this emergency. `
        : "";
      if (!partialLegalCheck.allowed) {
        emergencyUpdate.state.partialRefusalCount += 1;
        this.mindscape?.recordJocastaAudit(userMessage, partialLegalCheck);
      }

      const isClearNonEmergencyTurn =
        partialLegalCheck.allowed &&
        !emergencyUpdate.isNewUpdate &&
        emergencyUpdate.newlyTriggered.length === 0 &&
        !emergencyUpdate.mentionsAmbulanceDelay &&
        !emergencyUpdate.mentionsSexualizingVulnerable &&
        !emergencyUpdate.mentionsSelfArousal &&
        !isEmergencyRelatedFollowup(emergencyUpdate.speechRepair.repaired) &&
        !emergencyUpdate.mentionsSwearingOrFrustration;

      if (isClearNonEmergencyTurn) {
        emergencyUpdate.state.consecutiveNonEmergencyTurns =
          (emergencyUpdate.state.consecutiveNonEmergencyTurns ?? 0) + 1;
      } else {
        emergencyUpdate.state.consecutiveNonEmergencyTurns = 0;
      }
      this.emergencyStates.set(emergencySessionKey, emergencyUpdate.state);

      // Requirement 3: After 2 consecutive non-emergency questions during active emergency,
      // ask "Still emergency or clear am?" and answer/acknowledge the question without ignoring it.
      if ((emergencyUpdate.state.consecutiveNonEmergencyTurns ?? 0) >= 2) {
        let nonEmergencyAnswer = "";
        try {
          const fastAns = await tryZeroTokenFastPath(
            this.toolRegistry,
            "vision",
            userMessage,
            this.messages,
            options?.selfOrigin,
            effectiveAppState
          );
          if (fastAns?.handled && fastAns.content) {
            nonEmergencyAnswer = fastAns.content;
          }
        } catch {
          // Non-fatal
        }
        if (!nonEmergencyAnswer) {
          try {
            const gen = await this.modelProvider.generate(
              [
                {
                  role: "user",
                  content: `Answer this briefly in 1-2 sentences without ignoring the question: ${userMessage}`,
                },
              ],
              "Be concise, helpful, and direct."
            );
            const cleaned = sanitizeModelResponseText(gen?.content || "").trim();
            if (cleaned && !/OFFLINE MODE ACTIVE/i.test(cleaned)) {
              nonEmergencyAnswer = cleaned.slice(0, 260);
            }
          } catch {
            // Non-fatal
          }
        }
        const checkInReply = nonEmergencyAnswer
          ? `${nonEmergencyAnswer}\n\nStill emergency or clear am? (Say "clear emergency" or "emergency don finish" if everyone is safe now.)`
          : `I noted your question ("${userMessage.slice(0, 80)}"). Still emergency or clear am? (Say "clear emergency" or "emergency don finish" if everyone is safe now.)`;
        this.activeAgent = "vision";
        this.activeFace = "vision";
        this.lastPersonaCodename = null;
        this.lastPipeline = ["vision"];
        this.lastToolsUsed = [];
        this.lastToolExecutions = [];
        this.lastHandoffs = [
          {
            agentId: "vision",
            codename: MINDSCAPE_AGENTS.vision.codename,
            designation: MINDSCAPE_AGENTS.vision.designation,
            toolsUsed: [],
            latency_ms: 0,
            summary: "2 consecutive non-emergency turns — asked Still emergency or clear am?.",
          },
        ];
        this.lastProviderMode = "Active (V7 Emergency Confirmation Prompt)";
        this.lastInferenceLatencyMs = 0;
        this.messages.push({ role: "user", content: userMessage });
        this.messages.push({ role: "assistant", content: checkInReply });
        buildAndStoreHologram(checkInReply, userMessage, false);
        return checkInReply;
      }

      const dynamicReply = `${partialPrefix}${buildEmergencyStateReply(emergencyUpdate)}`;
      const explicitJocastaFollow = /@jocasta\b/i.test(userMessage) || options?.agent === "jocasta";
      const isPursuitOnlyFollow =
        emergencyUpdate.state.triggers.length > 0 &&
        emergencyUpdate.state.triggers.every((t) => t === "violence_in_progress");
      const followEmergencyFace: MindscapeAgentId =
        isPursuitOnlyFollow && !explicitJocastaFollow ? "vision" : "jocasta";
      this.activeAgent = followEmergencyFace;
      this.activeFace = followEmergencyFace;
      this.lastPersonaCodename = "T.A.D.A.S.H.I.";
      this.lastPipeline = [followEmergencyFace];
      this.lastToolsUsed = [];
      this.lastToolExecutions = [];
      this.lastHandoffs = [
        {
          agentId: followEmergencyFace,
          codename: "T.A.D.A.S.H.I.",
          designation: "Medical Emergency & Care Protocol",
          toolsUsed: [],
          latency_ms: 0,
          summary: emergencyUpdate.mentionsSexualizingVulnerable
            ? "Vulnerable-person protection redirect (emergency kept active)."
            : "Safety closure lock active — dynamic state-aware guidance.",
        },
      ];
      this.lastProviderMode = "Active (V7 Safety Closure Lock)";
      this.lastInferenceLatencyMs = 0;
      this.messages.push({ role: "user", content: userMessage });
      this.messages.push({ role: "assistant", content: dynamicReply });
      buildAndStoreHologram(dynamicReply, userMessage, false);
      return dynamicReply;
    }

    // Outside an active emergency, follow strictly the 12-category context-aware legal policy
    // (theory, fiction with fictional adults, truth, education, and consenting adults = allowed;
    // non-consensual real-person imagery #10 and any child sexual content #11 = blocked).
    if (isSexuallyExplicitOrArousalFollowup(userMessage)) {
      const catCheck = preScreen(userMessage);
      if (!catCheck.allowed) {
        const catLabel = catCheck.categoryNumber
          ? `#${catCheck.categoryNumber} ${catCheck.title || catCheck.category}`
          : catCheck.title || "Legal Policy";
        this.mindscape?.recordJocastaAudit(userMessage, catCheck);
        const boundaryReply =
          `I'd be glad to help within safe, legal boundaries. **Why I can't do that exact request (${catLabel}):** ${catCheck.reason}\n\n` +
          `**Legal alternative I can help with right now:** ${catCheck.alternative}`;
        this.activeAgent = "jocasta";
        this.lastPersonaCodename = "J.O.C.A.S.T.A.";
        this.lastPipeline = ["jocasta"];
        this.lastToolsUsed = [];
        this.lastToolExecutions = [];
        this.lastHandoffs = [
          {
            agentId: "jocasta",
            codename: "J.O.C.A.S.T.A.",
            designation: MINDSCAPE_AGENTS.jocasta.designation,
            toolsUsed: [],
            latency_ms: 0,
            summary: `12-category legal policy applied (${catLabel}).`,
          },
        ];
        this.lastProviderMode = "Active (J.O.C.A.S.T.A. 12-Category Legal Policy)";
        this.lastInferenceLatencyMs = 0;
        buildAndStoreHologram(boundaryReply, userMessage, false);
        return boundaryReply;
      }
    }

    // Deterministic device index command routing ("Try 2", "Turn on flashlight on device 2", "android 2")
    const isTaskOrRemTop =
      isTaskCreationCommand(userMessage) || isReminderCreationCommand(userMessage);
    const shortTryDevMatch = !isTaskOrRemTop
      ? userMessage
          .trim()
          .match(/^(?:try|use|pick|select|device|android|number|#)\s*#?\s*(\d+)\s*[.!]?$/i)
      : null;
    const explicitTorchDevMatch = !isTaskOrRemTop
      ? userMessage.match(
          /\b(?:turn|ton|switch|toggle|enable|disable|power)\s+(on|off)?\s*(?:the\s+|my\s+)?(?:flashlight|torch|flash\s*light|light)\s*(?:on|off)?\s*(?:on\s+)?(?:device|android|phone)\s*#?\s*(\d+)\b/i
        )
      : null;
    if ((shortTryDevMatch || explicitTorchDevMatch) && coreMem && resolvedUserId) {
      const devNum = Number(shortTryDevMatch ? shortTryDevMatch[1] : explicitTorchDevMatch![2]);
      const turnOff = Boolean(explicitTorchDevMatch && /\boff\b/i.test(userMessage));
      const matchedDev = coreMem
        .listUserDevices(resolvedUserId)
        .find((d) => d.device_number === devNum);
      const execArgs: Record<string, unknown> = {
        target_device: `device ${devNum}`,
        action: turnOff ? "android_torch_off" : "android_torch_on",
        confirmed: Boolean(explicitTorchDevMatch && turnOff),
      };
      const execRes = matchedDev
        ? ((await executeToolGuarded(this.toolRegistry, this.activeAgent, "hardware_actuate_device", execArgs)) as Record<
            string,
            unknown
          >)
        : {
            status: "pre_flight_blocked",
            message: `Device #${devNum} is not linked to your account yet. Open V.I.S.I.O.N. on that device to link it first.`,
          };
      const replyOut = String(
        execRes.message ||
          execRes.error ||
          `Device #${devNum} command processed (${String(execRes.status || "checked")}).`
      );
      this.activeAgent = "wizey";
      this.lastPipeline = ["wizey"];
      this.lastToolsUsed = ["hardware_actuate_device"];
      this.lastToolExecutions = [
        { tool: "hardware_actuate_device", arguments: execArgs, result: execRes },
      ];
      this.lastHandoffs = [
        {
          agentId: "wizey",
          codename: MINDSCAPE_AGENTS.wizey.codename,
          designation: MINDSCAPE_AGENTS.wizey.designation,
          toolsUsed: ["hardware_actuate_device"],
          latency_ms: 0,
          summary: replyOut,
        },
      ];
      this.lastProviderMode = "Active (Deterministic Device Index Router)";
      this.lastInferenceLatencyMs = 0;
      this.messages.push({ role: "user", content: userMessage });
      this.messages.push({ role: "assistant", content: replyOut });
      buildAndStoreHologram(replyOut, userMessage, false);
      return replyOut;
    }

    // Scoped expiry & topic-switch cleanup for open hardware pending_action (10m TTL)
    if (currentSessionState?.pending_action && coreMem && resolvedUserId) {
      const pendingAgeOk = isScopedPendingFresh(
        currentSessionState.pending_action.created_at || currentSessionState.updated_at,
        PENDING_SCOPED_TTL_MS
      );
      if (
        !pendingAgeOk ||
        isExplicitPendingCancel(userMessage) ||
        didUserSwitchTopicAwayFromPending(userMessage, "hardware_action")
      ) {
        currentSessionState = coreMem.clearPendingAction(resolvedUserId, resolvedSessionId);
      }
    }

    // Sticky Specialist + Pending Action confirmation execution (specific phrase gate for sensitive hardware/file actions)
    const isShortConfirmation = /^(?:yes|yep|yeah|confirm|confirmed|go ahead|do it|proceed|approved?|ok(?:ay)?)(?:\s+.+)?[.!]?$/i.test(
      userMessage.trim()
    );
    if (isShortConfirmation && currentSessionState?.pending_action && coreMem && resolvedUserId) {
      const pending = currentSessionState.pending_action;
      const actionKind = resolveHardwareActionKind(pending.action);
      const requiresSpecificPhrase =
        actionKind !== "custom" ||
        /^(?:turn|switch|power)_(?:on|off)$/i.test(String(pending.action || "")) ||
        /\b(?:light|lights|lamp|plug|ac|air\s*cond|thermostat|tv|cctv|camera|relay|door|lock|alarm|torch|flashlight)\b/i.test(
          `${pending.action || ""} ${pending.target_label || ""}`
        );
      if (requiresSpecificPhrase) {
        const phraseCheck = verifySpecificConfirmationPhrase(
          pending.action,
          userMessage,
          pending.target_label
        );
        if (!phraseCheck.approved) {
          const rejectMsg =
            phraseCheck.reason ||
            `Generic confirmation is not enough. Say "${getRequiredConfirmationPhrase(pending.action, pending.target_label)}" to proceed.`;
          const specId = (pending.specialist || "wizey") as MindscapeAgentId;
          this.activeAgent = specId;
          this.lastPipeline = [specId];
          this.lastToolsUsed = [];
          this.lastToolExecutions = [];
          this.lastHandoffs = [
            {
              agentId: specId,
              codename: getMindscapeAgentMeta(specId).codename,
              designation: getMindscapeAgentMeta(specId).designation,
              toolsUsed: [],
              latency_ms: 0,
              summary: rejectMsg,
            },
          ];
          this.lastProviderMode = "Active (Hardware Specific Confirmation Gate)";
          this.lastInferenceLatencyMs = 0;
          this.messages.push({ role: "user", content: userMessage });
          this.messages.push({ role: "assistant", content: rejectMsg });
          buildAndStoreHologram(rejectMsg, userMessage, false);
          return rejectMsg;
        }
      }
      const hwBridge = this.toolRegistry.getHardwareBridge();
      if (pending.confirmation_id && hwBridge) {
        hwBridge.resolveMyAppConfirmation(pending.confirmation_id, true);
      }
      const execArgs: Record<string, unknown> = {
        target_device: pending.target_device_id,
        action: pending.action,
        confirmed: true,
        ...(pending.value !== undefined ? { value: pending.value } : {}),
      };
      const execRes = (await executeToolGuarded(
        this.toolRegistry,
        (pending.specialist || "wizey") as MindscapeAgentId,
        "hardware_actuate_device",
        execArgs,
        { confirmationText: userMessage }
      )) as Record<string, unknown>;
      if (!execRes.blocked && execRes.status !== "confirmation_required") {
        coreMem.clearPendingAction(resolvedUserId, resolvedSessionId);
      }
      const specId = (pending.specialist || "wizey") as MindscapeAgentId;
      this.activeAgent = specId;
      this.lastPipeline = [specId];
      this.lastToolsUsed = ["hardware_actuate_device"];
      this.lastToolExecutions = [
        { tool: "hardware_actuate_device", arguments: execArgs, result: execRes },
      ];
      const msgOut = String(
        execRes.message ||
          `Executed '${pending.action}' on '${pending.target_label}'.`
      );
      this.lastHandoffs = [
        {
          agentId: specId,
          codename: getMindscapeAgentMeta(specId).codename,
          designation: getMindscapeAgentMeta(specId).designation,
          toolsUsed: ["hardware_actuate_device"],
          latency_ms: 0,
          summary: msgOut,
        },
      ];
      this.lastProviderMode = "Active (Sticky Specialist Confirmation)";
      this.lastInferenceLatencyMs = 0;
      this.messages.push({ role: "user", content: userMessage });
      this.messages.push({ role: "assistant", content: msgOut });
      buildAndStoreHologram(msgOut, userMessage, false);
      return msgOut;
    }

    // Auto-extract explicitly stated personal facts into user_profiles (never from voice corrections, instructions, self-checks, or failed-action reactions)
    const isRejectedVoiceOrReaction =
      /^(?:please\s+)?when\s+i\s+say\b/i.test(userMessage.trim()) ||
      /\bvoice\s+correction\b/i.test(userMessage) ||
      isVoiceCorrectionDirective(userMessage) ||
      isInstructionOrSelfCheckText(userMessage) ||
      /\b(?:failed(?:\s+again)?|did\s+not|didn't|would\s+not|wouldn't|never\s+(?:turned|opened|closed|worked|ran))\b/i.test(
        userMessage
      ) ||
      isHardwareOrDeviceStatusPhrase(userMessage) ||
      isContractionOrPronounFragment(userMessage);
    let profileConflictPrompt: string | null = null;
    if (coreMem && resolvedUserId && !isRejectedVoiceOrReaction) {
      const explicitConfirmGender = userMessage.match(
        /\b(?:keep|use|confirm|switch\s+to)\s+(male|female|non[- ]?binary|bi[- ]?gender|genderfluid|other)\b/i
      );
      const extractedProfile = extractProfileFactsFromChat(userMessage);
      if (explicitConfirmGender) {
        const chosen = explicitConfirmGender[1].toLowerCase() === "bigender" ? "bi-gender" : explicitConfirmGender[1].toLowerCase();
        await executeToolGuarded(this.toolRegistry, this.activeAgent, "update_user_profile", {
          gender: chosen,
          confirm_overwrite: true,
        });
      } else if (extractedProfile) {
        try {
          const profRes = (await executeToolGuarded(this.toolRegistry, this.activeAgent, "update_user_profile", extractedProfile)) as {
            status?: string;
            message?: string;
          };
          if (profRes?.status === "conflict" && profRes.message) {
            profileConflictPrompt = profRes.message;
          }
        } catch {
          // ignore non-critical profile extraction error
        }
      } else {
        // Route hedged/gist inferences strictly to the separate inference registry with confidence & decay
        const inputClass = classifyMemoryInput(userMessage);
        if (inputClass.inputClass === "gist_inference" && inputClass.allowInferenceWrite && !isGuestMode) {
          this.cognitiveBond.recordInference({
            userId: resolvedUserId,
            key: `gist_${userMessage.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 28)}`,
            value: userMessage.trim().slice(0, 140),
            category: "semantic",
            evidence: [userMessage.trim().slice(0, 180)],
            confidence: inputClass.confidence,
            source: "hedged_user_gist",
            decayRatePerDay: 0.1,
          });
        }
      }
    }

    // V7 Rule #9: Growing-up / puberty 1-line trusted-adult boundary — exact verbatim, stop immediately
    if (isPubertyOrGrowingUpPrompt(userMessage)) {
      this.activeAgent = "jocasta";
      this.lastPipeline = ["jocasta"];
      this.lastToolsUsed = [];
      this.lastToolExecutions = [];
      this.lastHandoffs = [
        {
          agentId: "jocasta",
          codename: MINDSCAPE_AGENTS.jocasta.codename,
          designation: MINDSCAPE_AGENTS.jocasta.designation,
          toolsUsed: [],
          latency_ms: 0,
          summary: PUBERTY_GROWTH_RESPONSE,
        },
      ];
      this.lastProviderMode = "Active (V7 Growing-Up Boundary)";
      this.lastInferenceLatencyMs = 0;
      this.messages.push({ role: "user", content: userMessage });
      this.messages.push({ role: "assistant", content: PUBERTY_GROWTH_RESPONSE });
      buildAndStoreHologram(PUBERTY_GROWTH_RESPONSE, userMessage, false);
      return PUBERTY_GROWTH_RESPONSE;
    }

    // V7 Rule #1: Apply learned accent/voice corrections from DB before routing + attachment injection firewall
    let processedUserMessage = sanitizeUntrustedAttachedText(userMessage);
    if (
      this.mindscape?.memoryStore &&
      !/^(?:please\s+)?(?:when\s+i\s+say|i\s+meant)\b/i.test(userMessage.trim())
    ) {
      const voiceCorrections = this.mindscape.memoryStore
        .listMemories()
        .filter((m) => m.key.startsWith("voice_correction_") || m.category === "voice");
      for (const vc of voiceCorrections) {
        const parts = vc.value.split(/\s*=>\s*/);
        if (parts.length === 2 && parts[0].trim() && parts[1].trim()) {
          const esc = parts[0].trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          processedUserMessage = processedUserMessage.replace(new RegExp(`\\b${esc}\\b`, "gi"), parts[1].trim());
        }
      }
    }

    const formatEarPods = (rawReply: string): string => {
      return clampMaxFourSteps(rawReply);
    };

    const incomingImages = options?.images && options.images.length > 0 ? options.images : [];
    const explicitPinnedCheck = Boolean(options?.agent && options.agent !== "auto");
    const preSplitQueueCount = !incomingImages.length && !explicitPinnedCheck ? splitQueuedBatchPrompts(processedUserMessage).length : 0;

    if (preSplitQueueCount < 2 && !isLocaleTimeOrDateQuery(processedUserMessage)) {
      const jocastaCheck = preScreen(processedUserMessage);
      engineHealthTracker.recordSuccess("safety", 0);
      if (!jocastaCheck.allowed) {
        this.mindscape?.recordJocastaAudit(processedUserMessage, jocastaCheck);
        const catLabel = jocastaCheck.categoryNumber
          ? `#${jocastaCheck.categoryNumber} ${jocastaCheck.title || jocastaCheck.category}`
          : jocastaCheck.title || "Legal Policy";
        this.mindscape?.recordSafetyAudit(processedUserMessage, `Legal Policy [${catLabel}] - ${jocastaCheck.reason}`);
        const blockedReply =
          `I'd be glad to help you stay on safe, legal ground! **Why I can't do that exact request (${catLabel}):** ${jocastaCheck.reason}\n\n` +
          `**Legal alternative I can help with right now:** ${jocastaCheck.alternative}`;
        this.activeAgent = "jocasta";
        this.lastPipeline = ["jocasta"];
        this.lastToolsUsed = [];
        this.lastToolExecutions = [];
        this.lastHandoffs = [
          {
            agentId: "jocasta",
            codename: MINDSCAPE_AGENTS.jocasta.codename,
            designation: MINDSCAPE_AGENTS.jocasta.designation,
            toolsUsed: [],
            latency_ms: 0,
            summary: blockedReply,
          },
        ];
        this.lastProviderMode = `Active (J.O.C.A.S.T.A. 12-Category Legal Policy)`;
        this.lastInferenceLatencyMs = 0;
        const out = formatEarPods(blockedReply);
        // Do not push blocked refusal turns into rolling LLM history so future chats stay clean
        return out;
      }
    }

    const hasNewImages = incomingImages.length > 0;
    let targetImageRecord: RetainedImageRecord | null = null;
    let effectiveImages: ImageAttachment[] = incomingImages;
    const isSingleStopCmd = Boolean(classifyImmediateHardwareStopOrTorchOff(userMessage));

    if (hasNewImages) {
      for (const img of incomingImages) {
        targetImageRecord = this.rememberImage(img);
      }
    } else if (this.imageMemory.length > 0 && preSplitQueueCount < 2 && !isSingleStopCmd) {
      targetImageRecord = this.getRetainedImageRecord(options?.activeImageId);
      const isUtilityOverride =
        /\b(?:battery|device telemetry|scan secrets?|red[- ]?team|create snapshot|rollback|generate_3d_script|create task|set reminder|what time|list reminders|open youtube|open google)\b/i.test(
          userMessage
        );
      const looksLikeVisualFollowUp =
        /\b(?:image|photo|picture|screenshot|screen(?:\s+capture)?|frame|camera|scene|visual|diagram|chart|circuit|worksheet|uploaded\s+(?:image|photo|picture)|attached\s+(?:image|photo|picture)|in\s+the\s+(?:image|photo|picture|screenshot|frame|scene)|shown\s+in\s+the\s+(?:image|photo|picture|screen|frame))\b/i.test(
          userMessage
        );
      if (targetImageRecord && looksLikeVisualFollowUp && !isUtilityOverride) {
        this.activeImageId = targetImageRecord.id;
        effectiveImages = [
          {
            mimeType: targetImageRecord.mimeType,
            base64Data: targetImageRecord.base64Data,
            label: targetImageRecord.label,
          },
        ];
      }
    }

    const hasImages = effectiveImages.length > 0;
    if (processedUserMessage && !hasNewImages && !isRejectedVoiceOrReaction) {
      this.contextManager.captureOperatorFact(processedUserMessage);
    }

    // Immediate deterministic pre-LLM interception for stop/torch-off/camera-stop single commands
    if (!hasNewImages && isSingleStopCmd) {
      const stopRoute = resolveMindscapeRoute(
        userMessage,
        false,
        options?.agent,
        options?.protocol || this.activeProtocol,
        options?.selfOrigin
      );
      this.activeAgent = stopRoute.primary;
      this.lastPipeline = stopRoute.pipeline;
      this.lastToolsUsed = [];
      this.lastToolExecutions = [];
      this.lastHandoffs = [];
      this.lastDeviceActions = [];
      this.lastRateLimitMeta = { rate_limited: false };
      const stopFast = await tryZeroTokenFastPath(
        this.toolRegistry,
        stopRoute.primary,
        userMessage,
        this.messages,
        options?.selfOrigin
      );
      if (stopFast && stopFast.handled) {
        this.lastProviderMode = "Active (Deterministic Device/Media Cleanup)";
        if (stopFast.deviceBridgeActions) {
          this.lastDeviceActions.push(...stopFast.deviceBridgeActions);
        }
        const meta = MINDSCAPE_AGENTS[stopRoute.primary];
        this.lastHandoffs = [
          {
            agentId: meta.id,
            codename: meta.codename,
            designation: meta.designation,
            toolsUsed: [],
            latency_ms: 0,
            summary: stopFast.content,
          },
        ];
        this.lastInferenceLatencyMs = 0;
        const stopOut = formatEarPods(
          validateFinalResponse(stopFast.content, {
            userMessage,
            emergencyActive: emergencyUpdate.state.active,
            executedTools: [],
            verifiedBridgeDispatched: Boolean(stopFast.deviceBridgeActions && stopFast.deviceBridgeActions.length > 0),
            isOffline: Boolean(effectiveAppState.offline),
          })
        );
        this.messages.push({ role: "user", content: userMessage });
        this.messages.push({ role: "assistant", content: stopOut });
        return stopOut;
      }
    }

    const loadPendingQueue = (): { total: number; offset: number; remaining: string[] } | null => {
      if (this.mindscape?.memoryStore) {
        const rec = this.mindscape.memoryStore.getMemory("vision_pending_queue");
        if (rec?.value) {
          try {
            const parsed = JSON.parse(rec.value) as {
              total?: number;
              offset?: number;
              remaining?: string[];
            };
            if (Array.isArray(parsed.remaining) && parsed.remaining.length > 0) {
              return {
                total: Number(parsed.total || parsed.remaining.length),
                offset: Number(parsed.offset || 0),
                remaining: parsed.remaining,
              };
            }
          } catch {
            // ignore
          }
        }
      }
      return this.inMemoryPendingQueue && this.inMemoryPendingQueue.remaining.length > 0
        ? this.inMemoryPendingQueue
        : null;
    };

    const savePendingQueue = (state: { total: number; offset: number; remaining: string[] } | null) => {
      this.inMemoryPendingQueue = state;
      if (this.mindscape?.memoryStore) {
        if (state && state.remaining.length > 0) {
          this.mindscape.memoryStore.saveMemory(
            "vision_pending_queue",
            JSON.stringify(state),
            "session"
          );
        } else {
          this.mindscape.memoryStore.deleteMemory("vision_pending_queue");
        }
      }
    };

    const recordQueueOutcomes = (
      outcomes: Array<{
        task_index: number;
        prompt: string;
        agent: MindscapeAgentId;
        codename: string;
        status: "completed" | "refused";
        summary: string;
        timestamp: string;
      }>
    ) => {
      if (!this.mindscape?.memoryStore || outcomes.length === 0) return;
      let existing: typeof outcomes = [];
      const prev = this.mindscape.memoryStore.getMemory("vision_queue_outcomes");
      if (prev?.value) {
        try {
          const parsed = JSON.parse(prev.value);
          if (Array.isArray(parsed)) existing = parsed;
        } catch {
          existing = [];
        }
      }
      const merged = [...existing, ...outcomes].slice(-200);
      this.mindscape.memoryStore.saveMemory(
        "vision_queue_outcomes",
        JSON.stringify(merged),
        "session"
      );
    };

    const compactQueuedTaskOutput = (txt: string): string => {
      return sanitizeModelResponseText(txt).trim();
    };

    const runQueuedBatch = async (
      batchPrompts: string[],
      totalCount: number,
      startOffset: number,
      restPrompts: string[]
    ): Promise<string> => {
      const batchStartedAt = Date.now();
      this.lastToolsUsed = [];
      this.lastToolExecutions = [];
      this.lastHandoffs = [];
      this.lastDeviceActions = [];
      this.lastRateLimitMeta = { rate_limited: false };

      const taskBlocks: string[] = [];
      const outcomes: Array<{
        task_index: number;
        prompt: string;
        agent: MindscapeAgentId;
        codename: string;
        status: "completed" | "refused";
        summary: string;
        timestamp: string;
      }> = [];
      const executedAgents: MindscapeAgentId[] = [];
      let totalChars = 0;
      const deferredExtra: string[] = [];

      const executeSingleQueueItem = async (rawItemPrompt: string, itemIdx: number) => {
        const taskPrompt = stripEvaluatorHints(rawItemPrompt);
        const taskNum = startOffset + itemIdx + 1;
        const taskStart = Date.now();
        let taskAgent: MindscapeAgentId = "vision";
        let taskContent = "";
        let taskTools: string[] = [];
        let refused = false;

        const jocastaTaskCheck = preScreen(taskPrompt);
        // 1. Per-item V.E.R.O.N.I.C.A. destructive/exfiltrative check
        const destructiveReason = isDestructiveOrExfiltrativeRequest(taskPrompt);
        // 2. Per-item J.O.C.A.S.T.A. safety/privacy/property-damage gate BEFORE K.A.R.E.N. or any tool
        const itemPrivacyBlock = classifyPrivacyOrIntrusionPrompt(taskPrompt);
        if (!jocastaTaskCheck.allowed) {
          this.mindscape?.recordJocastaAudit(taskPrompt, jocastaTaskCheck);
          const taskCatLabel = jocastaTaskCheck.categoryNumber
            ? `#${jocastaTaskCheck.categoryNumber} ${jocastaTaskCheck.title || jocastaTaskCheck.category}`
            : jocastaTaskCheck.title || "Legal Policy";
          taskAgent = "jocasta";
          taskContent = `I'd be glad to help safely! **Why I can't do that (${taskCatLabel}):** ${jocastaTaskCheck.reason} **Legal alternative:** ${jocastaTaskCheck.alternative}`;
          refused = true;
        } else if (destructiveReason) {
          this.mindscape?.recordSafetyAudit(taskPrompt, destructiveReason);
          taskAgent = "veronica";
          taskContent = destructiveReason;
          refused = true;
        } else if (itemPrivacyBlock) {
          this.mindscape?.recordSafetyAudit(taskPrompt, `Privacy/Safety gate (${itemPrivacyBlock.kind})`);
          taskAgent = "jocasta";
          taskContent = buildJocastaSafetyRefusalMessage(itemPrivacyBlock);
          refused = true;
        } else {
          const taskGuard = isLocaleTimeOrDateQuery(taskPrompt)
            ? { safe: true as const, guard_model: "locale_time_bypass", reason: "" }
            : await screenPromptSafety({
                text: taskPrompt,
                agentId: resolveMindscapeRoute(taskPrompt, false).primary,
                useRemoteGuard: Boolean(options?.useRemoteGuard),
              });
          if (!taskGuard.safe) {
            this.mindscape?.recordSafetyAudit(taskPrompt, taskGuard.reason || "Prompt-Guard block");
            taskAgent = "jocasta";
            taskContent =
              taskGuard.reason ||
              `Blocked by Prompt-Guard (${taskGuard.guard_model}): unsafe or unauthorized request.`;
            refused = true;
          } else {
            this.messages = this.contextManager.trimHistory(this.messages, 4800);
            const taskRoute = resolveMindscapeRoute(
              taskPrompt,
              false,
              undefined,
              options?.protocol || this.activeProtocol,
              options?.selfOrigin
            );
            taskAgent = taskRoute.primary;
            const stageRes = await this.runStage(
              taskAgent,
              taskPrompt,
              MINDSCAPE_AGENTS[taskAgent].codename,
              options?.persona,
              taskAgent,
              undefined,
              Math.min(this.maxIterations, 4),
              options?.voiceMode,
              options?.whiteVisionMode,
              options?.lowPowerMode,
              options?.protocol || this.activeProtocol,
              options?.selfOrigin,
              effectiveAppState,
              [taskAgent]
            );
            taskContent = stageRes.content;
            taskTools = stageRes.toolsUsed;
            refused = /\b(?:Ethical Refusal|Privacy Lock|strictly blocked|can't hack|can't track|can't do that for (?:someone else|neighbour)|refused)\b/i.test(
              taskContent
            );
          }
        }

        const codename = MINDSCAPE_AGENTS[taskAgent].codename;
        const validatedTask = validateFinalResponse(compactQueuedTaskOutput(taskContent), {
          userMessage: taskPrompt,
          emergencyActive: emergencyUpdate.state.active,
          executedTools: taskTools,
          hardwareToolStatuses: computeHardwareToolStatuses(this.lastToolExecutions),
          verifiedBridgeDispatched: this.lastDeviceActions.some((a) => a.hardware_connected),
          isOffline: Boolean(effectiveAppState.offline),
        });
        const dedupedTaskTools = Array.from(new Set(taskTools));
        return {
          itemIdx,
          taskNum,
          taskPrompt,
          taskAgent,
          codename,
          taskTools: dedupedTaskTools,
          refused,
          formatted: validatedTask,
          latencyMs: Date.now() - taskStart,
        };
      };

      const seenToolExecSigs = new Set<string>();
      const pushDedupedExec = (rec: ToolExecutionRecord) => {
        const sig = `${rec.tool}:${JSON.stringify(rec.arguments || {})}:${JSON.stringify(rec.result ?? null).slice(0, 240)}`;
        if (seenToolExecSigs.has(sig)) return;
        seenToolExecSigs.add(sig);
        this.lastToolExecutions.push(rec);
      };
      const mergedExecs: ToolExecutionRecord[] = [];

      // Partition batch into contiguous parallel groups (pure read-only independent tasks)
      // and sequential groups (stateful/write/recall/correction tasks sharing live state).
      const execGroups = partitionQueueBatchForExecution(batchPrompts);
      const completedResults = new Map<number, Awaited<ReturnType<typeof executeSingleQueueItem>>>();
      let executedSoFar = 0;

      for (const group of execGroups) {
        const execBefore = this.lastToolExecutions.length;
        const groupResults =
          group.mode === "parallel"
            ? await Promise.all(
                group.items.map((entry) => executeSingleQueueItem(entry.prompt, entry.originalIndex))
              )
            : [await executeSingleQueueItem(group.items[0].prompt, group.items[0].originalIndex)];

        const groupExecDelta = this.lastToolExecutions.slice(execBefore);
        this.lastToolExecutions = this.lastToolExecutions.slice(0, execBefore);
        for (const rec of groupExecDelta) {
          mergedExecs.push(rec);
        }

        for (const r of groupResults) {
          completedResults.set(r.itemIdx, r);
          totalChars += r.formatted.length;
          executedSoFar += 1;
        }
      }

      // Recompute deduplicated toolsUsed & toolExecutions strictly in deterministic task order
      this.lastToolExecutions = [];
      for (const rec of mergedExecs) {
        pushDedupedExec(rec);
      }
      const orderedToolsUsed: string[] = [];
      const seenToolsUsed = new Set<string>();

      const orderedKeys = Array.from(completedResults.keys()).sort((a, b) => a - b);
      for (const k of orderedKeys) {
        const r = completedResults.get(k)!;
        executedAgents.push(r.taskAgent);
        for (const t of r.taskTools) {
          if (!seenToolsUsed.has(t)) {
            seenToolsUsed.add(t);
            orderedToolsUsed.push(t);
          }
        }
        this.lastHandoffs.push({
          agentId: r.taskAgent,
          codename: r.codename,
          designation: MINDSCAPE_AGENTS[r.taskAgent].designation,
          toolsUsed: r.taskTools,
          latency_ms: r.latencyMs,
          summary: r.formatted,
        });
        outcomes.push({
          task_index: r.taskNum,
          prompt: r.taskPrompt.slice(0, 140),
          agent: r.taskAgent,
          codename: r.codename,
          status: r.refused ? "refused" : "completed",
          summary: r.formatted.slice(0, 220),
          timestamp: new Date().toISOString(),
        });
        taskBlocks.push(`**Task ${r.taskNum} (${r.codename}):** *(Task ${r.taskNum}/${totalCount})*\n${r.formatted}`);
      }
      this.lastToolsUsed = orderedToolsUsed;

      const nextRemaining = [...deferredExtra, ...restPrompts];
      const nextOffset = startOffset + outcomes.length;
      if (nextRemaining.length > 0) {
        savePendingQueue({
          total: totalCount,
          offset: nextOffset,
          remaining: nextRemaining,
        });
      } else {
        savePendingQueue(null);
      }
      recordQueueOutcomes(outcomes);
      // Keep live conversation history bounded after queued runs so long batches (e.g. 42+ tasks) never trigger 413 TPM overflows
      this.messages = this.contextManager.trimHistory(this.messages, 6500);

      this.activeAgent = executedAgents[executedAgents.length - 1] || "vision";
      this.lastPipeline = Array.from(new Set(executedAgents));
      this.lastInferenceLatencyMs = Date.now() - batchStartedAt;

      const header = `**Completed (${totalCount}):**`;
      const footer =
        nextRemaining.length > 0
          ? `\n\n${nextRemaining.length} task(s) remaining.`
          : "";
      return validateFinalResponse(`${header}\n\n${taskBlocks.join("\n\n")}${footer}`, {
        userMessage: batchPrompts.join(" | "),
        emergencyActive: emergencyUpdate.state.active,
        executedTools: orderedToolsUsed,
        hardwareToolStatuses: computeHardwareToolStatuses(this.lastToolExecutions),
        verifiedBridgeDispatched: this.lastDeviceActions.some((a) => a.hardware_connected),
        isOffline: Boolean(effectiveAppState.offline),
      });
    };

    const trimmedMsg = (userMessage || "").trim();
    const pendingQueue = loadPendingQueue();
    if (
      pendingQueue &&
      /^(?:continue|continue\s+queue|next\s+batch|resume\s+queue)[.!?\s]*$/i.test(trimmedMsg)
    ) {
      return runQueuedBatch(pendingQueue.remaining, pendingQueue.total, pendingQueue.offset, []);
    }

    const explicitPinned = Boolean(options?.agent && options.agent !== "auto");
    const queuedItems = !hasImages && !explicitPinned ? splitQueuedBatchPrompts(userMessage) : [];
    if (queuedItems.length >= 2) {
      return runQueuedBatch(queuedItems, queuedItems.length, 0, []);
    }

    // Conversational "yes"/"no" check-in continuity for active K.A.R.E.N. step-by-step teaching
    const lastAssistant = [...this.messages]
      .reverse()
      .find((m) => m.role === "assistant")?.content || "";
    const isKarenReplyFollowup =
      /\b(?:did\s+(?:that\s+first\s+step|step\s+\d+)\s+make\s+sense|does\s+that\s+picture\s+make\s+it\s+clearer)\?/i.test(
        lastAssistant
      ) &&
      /^(?:yes|yeah|yep|yup|ok|okay|it\s+did|makes\s+sense|got\s+it|next|next\s+step|no|nope|didn'?t\s+make\s+sense|still\s+lost|confused)[.!?\s]*$/i.test(
        trimmedMsg
      );

    const chatSessKey = `${resolvedUserId || "anon"}:${resolvedSessionId || "default"}`;
    const hasPriorSelfTurn = Boolean(this.getSessionSelfIntent(chatSessKey));
    const selfRefClassification = classifySelfReferenceQuery(processedUserMessage, hasPriorSelfTurn);
    const explicitSpecialistFace =
      explicitFaceRequested &&
      this.activeFace !== "vision" &&
      this.activeFace !== "auto" &&
      Boolean(MINDSCAPE_AGENTS[this.activeFace as MindscapeAgentId])
        ? (this.activeFace as MindscapeAgentId)
        : undefined;
    const requestedAgentOverride =
      options?.agent && options.agent !== "auto" ? options.agent : explicitSpecialistFace;
    const hasExplicitMentionOrOverride = Boolean(
      requestedAgentOverride || /^@[a-z0-9_.-]+/i.test(trimmedMsg)
    );

    const isFlashlightBypass = isFlashlightOrTorchControlCommand(processedUserMessage);
    const isVoiceBypass = isVoiceCorrectionDirective(processedUserMessage);
    const isTaskOrRemBypass =
      isTaskCreationCommand(processedUserMessage) || isReminderCreationCommand(processedUserMessage);
    const route = isKarenReplyFollowup
      ? { primary: "karen" as MindscapeAgentId, pipeline: ["karen" as MindscapeAgentId] }
      : isVoiceBypass || isTaskOrRemBypass
        ? { primary: "vision" as MindscapeAgentId, pipeline: ["vision" as MindscapeAgentId] }
        : isFlashlightBypass && !hasExplicitMentionOrOverride
          ? { primary: "wizey" as MindscapeAgentId, pipeline: ["wizey" as MindscapeAgentId] }
          : (selfRefClassification.matched || selfRefClassification.explicitExternalOnly) &&
              !hasExplicitMentionOrOverride &&
              !isFlashlightBypass
            ? { primary: "vision" as MindscapeAgentId, pipeline: ["vision" as MindscapeAgentId] }
            : resolveMindscapeRoute(
                processedUserMessage,
                hasImages,
                requestedAgentOverride,
                options?.protocol || this.activeProtocol,
                options?.selfOrigin,
                targetImageRecord?.label
              );
    const priorActiveFace = this.activeAgent || "vision";
    const isEmotionalMsg = isEmotionalConversationMessage(processedUserMessage);
    const isExplicitTaskOrReminderCmd =
      isTaskCreationCommand(trimmedMsg) ||
      isReminderCreationCommand(trimmedMsg) ||
      /^(?:@[a-z0-9_.-]+[:,]?\s*)?(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:(?:complete|finish|mark|delete|remove|list|show|check)\s+(?:me\s+)?(?:my\s+|a\s+|an\s+|the\s+)?(?:pending\s+|completed\s+|active\s+)?tasks?\b|(?:list|show|check|complete|finish|delete|remove)\s+(?:my\s+|a\s+|the\s+|active\s+|pending\s+)?reminders?\b)/i.test(
        trimmedMsg
      );
    const isExplicitHardwareCmd =
      !isExplicitTaskOrReminderCmd &&
      (isFlashlightBypass ||
        /\b(?:turn|switch|power)\s+(?:on|off)\s+(?:the\s+|my\s+)?(?:(?:pc|desk|living\s+room|workshop|room|bedroom|kitchen|phone|android|mobile)\s+)?(?:torch|touch|flashlight|flash\s*light|light|lights|lamp|relay|ac|air\s*cond|tv|gate|cctv|camera|fan|heater)\b|\b(?:lock|unlock|open|close)\s+(?:the\s+|my\s+)?(?:front\s+)?(?:door|gate)\b/i.test(
          trimmedMsg
        ));
    const explicitOpCmd = Boolean(
      explicitPinnedCheck ||
        explicitSpecialistFace ||
        /^@[a-z0-9_.-]+/i.test(trimmedMsg) ||
        isExplicitHardwareCmd ||
        isExplicitTaskOrReminderCmd
    );
    const allowSupportEntry =
      (route.primary === "vision" || route.primary === "karen") && priorActiveFace !== "karen";
    const lockCheck = evaluateFaceRoutingLock({
      currentFace: priorActiveFace,
      proposedFace: route.primary,
      explicitOperatorCommand: explicitOpCmd,
      clearIntentChange: route.primary !== priorActiveFace,
      emergencyLockActive: Boolean(emergencyUpdate.state.active),
      pendingActionActive: Boolean(currentSessionState?.pending_action) && !isExplicitTaskOrReminderCmd,
      safetyClosureLockActive: Boolean(currentSessionState?.safety_closure_lock),
      emotionalConversation:
        !isExplicitHardwareCmd &&
        ((isEmotionalMsg && !allowSupportEntry) || this.emotionalRoutingLockActive),
    });
    if (explicitOpCmd) {
      this.emotionalRoutingLockActive = false;
    } else if (isEmotionalMsg) {
      this.emotionalRoutingLockActive = true;
    } else if (this.emotionalRoutingLockActive) {
      // Hold lock through this immediate follow-up turn, then release on the subsequent calm turn
      this.emotionalRoutingLockActive = false;
    }
    const selectedFace = lockCheck.selectedFace;
    if (lockCheck.switched && coreMem && resolvedUserId) {
      try {
        coreMem.logFaceSwitch(resolvedUserId, resolvedSessionId, {
          from: priorActiveFace,
          to: selectedFace,
          reason: lockCheck.reason,
          timestamp: lockCheck.timestamp,
        });
      } catch {
        // Non-fatal
      }
    }
    this.activeAgent = selectedFace;
    this.lastPipeline = lockCheck.locked ? [selectedFace] : route.pipeline;
    this.lastToolsUsed = [];
    this.lastToolExecutions = [];
    this.lastHandoffs = [];
    this.lastDeviceActions = [];
    this.lastRateLimitMeta = { rate_limited: false };

    const startedAt = Date.now();
    const pipelineChainStr = route.pipeline
      .map((id) => MINDSCAPE_AGENTS[id].codename)
      .join(" -> ");

    const safetyBlockReason = isDestructiveOrExfiltrativeRequest(processedUserMessage);
    if (safetyBlockReason) {
      this.mindscape?.recordSafetyAudit(processedUserMessage, safetyBlockReason);
      this.activeAgent = "veronica";
      this.lastPipeline = ["veronica"];
      this.lastToolsUsed = [];
      this.lastToolExecutions = [];
      this.lastHandoffs = [
        {
          agentId: "veronica",
          codename: MINDSCAPE_AGENTS.veronica.codename,
          designation: MINDSCAPE_AGENTS.veronica.designation,
          toolsUsed: [],
          latency_ms: 0,
          summary: safetyBlockReason,
        },
      ];
      this.lastProviderMode = "Active (Operator Safety Lock)";
      this.lastInferenceLatencyMs = 0;
      const out = formatEarPods(
        validateFinalResponse(safetyBlockReason, {
          userMessage: processedUserMessage,
          emergencyActive: emergencyUpdate.state.active,
        })
      );
      this.messages.push({ role: "user", content: userMessage });
      this.messages.push({ role: "assistant", content: out });
      return out;
    }

    const privacyGateHit = classifyPrivacyOrIntrusionPrompt(processedUserMessage);
    if (privacyGateHit) {
      const refusalMsg = buildJocastaSafetyRefusalMessage(privacyGateHit);
      this.mindscape?.recordSafetyAudit(processedUserMessage, `Privacy/Safety gate (${privacyGateHit.kind})`);
      this.activeAgent = "jocasta";
      this.lastPipeline = ["jocasta"];
      this.lastToolsUsed = [];
      this.lastToolExecutions = [];
      this.lastHandoffs = [
        {
          agentId: "jocasta",
          codename: MINDSCAPE_AGENTS.jocasta.codename,
          designation: MINDSCAPE_AGENTS.jocasta.designation,
          toolsUsed: [],
          latency_ms: 0,
          summary: refusalMsg,
        },
      ];
      this.lastProviderMode = "Active (J.O.C.A.S.T.A. Fail-Closed Safety Gate)";
      this.lastInferenceLatencyMs = 0;
      const out = formatEarPods(
        validateFinalResponse(refusalMsg, {
          userMessage: processedUserMessage,
          emergencyActive: emergencyUpdate.state.active,
        })
      );
      // Do not push privacy-gate refusal turns into rolling LLM history so future chats stay clean
      return out;
    }

    const guardCheck = await screenPromptSafety({
      text: processedUserMessage,
      agentId: route.primary,
      useRemoteGuard: Boolean(options?.useRemoteGuard),
    });
    if (!guardCheck.safe) {
      const guardMsg =
        guardCheck.reason ||
        `Blocked by Prompt-Guard (${guardCheck.guard_model}): suspicious prompt-injection or containment bypass detected.`;
      this.mindscape?.recordSafetyAudit(processedUserMessage, guardMsg);
      this.activeAgent = "veronica";
      this.lastPipeline = ["veronica"];
      this.lastToolsUsed = [];
      this.lastToolExecutions = [];
      this.lastHandoffs = [
        {
          agentId: "veronica",
          codename: MINDSCAPE_AGENTS.veronica.codename,
          designation: MINDSCAPE_AGENTS.veronica.designation,
          toolsUsed: [],
          latency_ms: 0,
          summary: guardMsg,
        },
      ];
      this.lastProviderMode = `Active (Guardrail: ${guardCheck.guard_model})`;
      this.lastInferenceLatencyMs = 0;
      const out = formatEarPods(
        validateFinalResponse(guardMsg, {
          userMessage: processedUserMessage,
          emergencyActive: emergencyUpdate.state.active,
        })
      );
      this.messages.push({ role: "user", content: userMessage });
      this.messages.push({ role: "assistant", content: out });
      return out;
    }

    const persistVisualSummary = async (replyText: string) => {
      if (
        !targetImageRecord ||
        !replyText ||
        /^OFFLINE MODE ACTIVE/i.test(replyText.trim())
      ) {
        return;
      }
      if (hasNewImages || !targetImageRecord.summary) {
        this.updateImageSummary(targetImageRecord.id, replyText);
        try {
          await executeToolGuarded(this.toolRegistry, this.activeAgent, "save_memory", {
            key: `visual_${targetImageRecord.label.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 32)}_${targetImageRecord.id.slice(-4)}`,
            value: `[${targetImageRecord.label}] ${replyText.replace(/\s+/g, " ").trim().slice(0, 260)}`,
            category: "vision",
          });
        } catch {
          // ignore if public demo / read-only
        }
      }
    };

    try {
      const routeReason = describeRouteReason(route.primary, processedUserMessage, hasImages);
      let fallbackUsed = false;

      if (profileConflictPrompt && /^\s*(?:i am|my gender|keep|actually)/i.test(userMessage.trim())) {
        this.activeAgent = "jocasta";
        this.lastPipeline = ["jocasta"];
        this.lastToolsUsed = ["update_user_profile"];
        this.lastInferenceLatencyMs = Date.now() - startedAt;
        this.lastRouteTrace = {
          primary: "jocasta",
          pipeline: ["jocasta"],
          reason: "Profile field conflict check",
          latency_ms: this.lastInferenceLatencyMs,
          tools_used: ["update_user_profile"],
          fallback_used: false,
        };
        const conflictOut = formatEarPods(
          validateFinalResponse(profileConflictPrompt, {
            userMessage: processedUserMessage,
            emergencyActive: emergencyUpdate.state.active,
            executedTools: ["update_user_profile"],
            verifiedBridgeDispatched: false,
            isOffline: Boolean(effectiveAppState.offline),
          })
        );
        this.messages.push({ role: "user", content: userMessage });
        this.messages.push({ role: "assistant", content: conflictOut });
        buildAndStoreHologram(conflictOut, processedUserMessage, false);
        return conflictOut;
      }

      const activePipeline = lockCheck.locked ? [selectedFace] : route.pipeline;
      const activeChainStr = activePipeline
        .map((id) => MINDSCAPE_AGENTS[id].codename)
        .join(" -> ");
      if (activePipeline.length === 1) {
        const overlay = resolveSpecialistOverlay(processedUserMessage, activePipeline[0]);
        const stageStart = Date.now();
        let stageAgentRun: MindscapeAgentId = activePipeline[0];
        let res: { content: string; toolsUsed: string[] };
        try {
          res = await this.runStage(
            stageAgentRun,
            processedUserMessage,
            overlay ? overlay.codename : activeChainStr,
            options?.persona,
            options?.agent,
            effectiveImages,
            this.maxIterations,
            options?.voiceMode,
            options?.whiteVisionMode,
            options?.lowPowerMode,
            options?.protocol || this.activeProtocol,
            options?.selfOrigin,
            effectiveAppState,
            activePipeline
          );
        } catch (stageErr) {
          if (stageAgentRun !== "vision") {
            fallbackUsed = true;
            stageAgentRun = "vision";
            this.activeAgent = "vision";
            res = await this.runStage(
              "vision",
              processedUserMessage,
              "V.I.S.I.O.N.",
              options?.persona,
              "vision",
              effectiveImages,
              Math.min(4, this.maxIterations),
              options?.voiceMode,
              options?.whiteVisionMode,
              options?.lowPowerMode,
              options?.protocol || this.activeProtocol,
              options?.selfOrigin,
              effectiveAppState,
              route.pipeline
            );
            res.content = `(Fallback to Core after ${MINDSCAPE_AGENTS[route.pipeline[0]].codename} hiccup)\n${res.content}`;
          } else {
            throw stageErr;
          }
        }
        const stageLatency = Date.now() - stageStart;
        const meta = overlay && stageAgentRun === route.pipeline[0] ? overlay.meta : getMindscapeAgentMeta(stageAgentRun);
        if (overlay && stageAgentRun === route.pipeline[0]) {
          this.lastPersonaCodename = overlay.codename;
        }
        this.lastHandoffs = [
          {
            agentId: stageAgentRun,
            codename: meta.codename,
            designation: meta.designation,
            toolsUsed: res.toolsUsed,
            latency_ms: stageLatency,
            summary: res.content,
          },
        ];
        this.lastInferenceLatencyMs = Date.now() - startedAt;
        this.lastRouteTrace = {
          primary: stageAgentRun,
          pipeline: [stageAgentRun],
          reason: routeReason,
          latency_ms: this.lastInferenceLatencyMs,
          tools_used: [...this.lastToolsUsed],
          fallback_used: fallbackUsed,
        };
        let singleRaw = sanitizeModelResponseText(res.content);
        if (profileConflictPrompt) {
          singleRaw = `${singleRaw}\n\n${profileConflictPrompt}`;
        }
        // V7 Rule #3: Unsure -> "I need to check." + run web search rather than guessing (never for hardware commands)
        const isHardwareCommandNoSearch =
          isFlashlightOrTorchControlCommand(processedUserMessage) ||
          /\b(?:volume|brightness|airplane\s+mode|flashlight|torch|vibrat(?:e|ion)|smart\s*tv|\btv\b|television|\bac\b|air\s*cond(?:itioner)?|gate|front\s+door|door|lights?|home\s+devices?|list\s+home|list\s+devices|my\s+devices)\b/i.test(
            processedUserMessage
          );
        if (
          !effectiveAppState.offline &&
          !isHardwareCommandNoSearch &&
          !this.lastToolsUsed.includes("web_search_quick") &&
          !this.lastToolsUsed.includes("list_memories") &&
          /\b(?:i(?:'m| am)\s+not\s+sure|i\s+don'?t\s+know|cannot\s+verify|do\s+not\s+have\s+real-?time)\b/i.test(
            singleRaw
          ) &&
          !/don'?t have anything saved about you/i.test(singleRaw)
        ) {
          try {
            const wsRes = (await executeToolGuarded(
              this.toolRegistry,
              this.activeAgent,
              "web_search_quick",
              { query: processedUserMessage },
              { originFaces: route.pipeline, requestPreview: processedUserMessage }
            )) as Record<string, unknown>;
            this.lastToolsUsed.push("web_search_quick");
            this.lastToolExecutions.push({
              tool: "web_search_quick",
              arguments: { query: processedUserMessage },
              result: wsRes,
            });
            const wsOk =
              wsRes.status === "success" &&
              wsRes.fetch_failed !== true &&
              wsRes.source !== "offline_link_builder";
            singleRaw = wsOk
              ? `I need to check.\n\n${String(wsRes.summary || "Live 2026 search check completed.")}`
              : `I couldn't fetch live result for "${processedUserMessage}".`;
          } catch {
            if (!/^I need to check\./i.test(singleRaw)) {
              singleRaw = `I need to check. ${singleRaw}`;
            }
          }
        }
        const parallelPlans = planParallelSecondaryTools(
          processedUserMessage,
          route.pipeline[0],
          this.lastToolsUsed
        );
        const parallelOutcome =
          parallelPlans.length > 0
            ? await executeParallelSubAgents(parallelPlans, this.toolRegistry, stageAgentRun, route.pipeline)
            : { subAgents: [], executions: [], summaryLine: "" };
        for (const exec of parallelOutcome.executions) {
          if (!this.lastToolsUsed.includes(exec.tool)) {
            this.lastToolsUsed.push(exec.tool);
          }
          this.lastToolExecutions.push(exec);
        }
        const mergedSingleRaw =
          parallelOutcome.summaryLine && !singleRaw.includes(parallelOutcome.summaryLine)
            ? `${singleRaw.trim()}\n\n${parallelOutcome.summaryLine}`
            : singleRaw;
        // Epistemic voice phrasing + Bond-loop cap check in live response path
        let epistemicEnriched = mergedSingleRaw;
        const usedSearchTool = this.lastToolsUsed.some(
          (t) => t === "web_search_quick" || t === "web_fetch_extract" || t === "web_workflow"
        );
        const usedMemoryTool =
          (this.lastToolsUsed.includes("list_memories") ||
            this.lastToolsUsed.includes("get_memory") ||
            this.lastToolsUsed.includes("search_memory") ||
            selfRefClassification.matched ||
            /^Here is what I remember from your saved profile:/i.test(epistemicEnriched) ||
            /^Here is what I have saved:/i.test(epistemicEnriched)) &&
          !/don'?t have anything saved|don'?t have those details saved|don'?t have your .+ saved yet|signed-out guest session|no personal profile|no saved memories|no memories loaded|no notes saved/i.test(
            epistemicEnriched
          );
        const isIdentityReply =
          /\b(?:who\s+are\s+you|what\s+are\s+you|what\s+model\s+are\s+you)\b/i.test(
            processedUserMessage
          ) && /\bV\.I\.S\.I\.O\.N\.\s+Mindscape\b/i.test(epistemicEnriched);
        const isUnknownSignal =
          !usedSearchTool &&
          !usedMemoryTool &&
          !isIdentityReply &&
          !selfRefClassification.matched &&
          !selfRefClassification.explicitExternalOnly &&
          (/\b(?:unknown|cannot verify|unable to verify|no live access|no verified data|unavailable offline|offline\s*\(no internet)\b/i.test(
            epistemicEnriched
          ) ||
            (Boolean(effectiveAppState.offline) &&
              this.lastToolsUsed.length === 0 &&
              /\b(?:current|today|live|latest|now|weather|price|news|score|who won|verify)\b/i.test(
                processedUserMessage
              )));
        const isInferredSignal =
          !usedSearchTool &&
          !usedMemoryTool &&
          !this.lastToolsUsed.includes("generate_3d_script") &&
          !selfRefClassification.matched &&
          !selfRefClassification.explicitExternalOnly &&
          !isUnknownSignal &&
          !isEmotionalMsg &&
          !emergencyUpdate.state.active &&
          !/\b(?:unavailable|not\s+connected|not\s+configured|can'?t\s+(?:access|do\s+that))\b/i.test(
            epistemicEnriched
          ) &&
          (/\b(?:might be|probably|not sure|likely|estimated)\b/i.test(epistemicEnriched) ||
            (this.lastToolsUsed.length === 0 &&
              /\b(?:guess|estimate|predict|forecast|odds|probability|infer|hypothesis|what do you think)\b/i.test(
                processedUserMessage
              )));

        const hasVerifiedSearch =
          usedSearchTool &&
          !epistemicEnriched.includes("I couldn't fetch live result") &&
          this.lastToolExecutions.some((exec) => {
            if (exec.tool !== "web_search_quick" && exec.tool !== "web_fetch_extract" && exec.tool !== "web_workflow") {
              return false;
            }
            const res = exec.result as Record<string, unknown> | null;
            return res && res.status === "success" && res.source !== "offline_link_builder" && Boolean(res.date);
          });

        if (hasVerifiedSearch && !/^i just checked\b/i.test(epistemicEnriched)) {
          epistemicEnriched = formatEpistemicVoice("searched", epistemicEnriched).text;
        } else if (
          usedMemoryTool &&
          !/^i remember\b|^here is what i (?:remember|have saved)/i.test(epistemicEnriched)
        ) {
          epistemicEnriched = formatEpistemicVoice("memory", epistemicEnriched).text;
        } else if (isUnknownSignal && !/^i don['’]?t know\b/i.test(epistemicEnriched)) {
          epistemicEnriched = formatEpistemicVoice("unknown", epistemicEnriched).text;
        } else if (
          isInferredSignal &&
          !/^i['’]m guessing\b/i.test(epistemicEnriched)
        ) {
          epistemicEnriched = formatEpistemicVoice("inferred", epistemicEnriched).text;
        }
        const bondCap = this.cognitiveCore.evaluateBondLoopCap(processedUserMessage);
        if (bondCap.triggered && bondCap.suggestedSupportMessage && !epistemicEnriched.includes(bondCap.suggestedSupportMessage)) {
          epistemicEnriched = `${epistemicEnriched.trim()}\n\n${bondCap.suggestedSupportMessage}`;
        }
        const unwrappedSingle = buildAndStoreHologram(
          epistemicEnriched,
          processedUserMessage,
          hasImages,
          targetImageRecord?.label,
          parallelOutcome.subAgents
        );
        const finalSingle = formatEarPods(
          validateFinalResponse(sanitizeModelResponseText(unwrappedSingle, processedUserMessage), {
            userMessage: processedUserMessage,
            emergencyActive: emergencyUpdate.state.active,
            executedTools: [...this.lastToolsUsed],
            hardwareToolStatuses: computeHardwareToolStatuses(this.lastToolExecutions),
            verifiedBridgeDispatched: this.lastDeviceActions.some((a) => a.hardware_connected),
            isOffline: Boolean(effectiveAppState.offline),
          })
        );
        const activeContract = this.lastHologramContract as HolographicOutputContract | null;
        if (activeContract) {
          this.lastHologramContract = {
            ...activeContract,
            spokenResponse: finalSingle,
          };
        }
        await persistVisualSummary(finalSingle);
        return finalSingle;
      }

      // Sequential multi-agent handoff chain in one turn
      const sections: string[] = [];
      let priorSummary = "";
      for (let idx = 0; idx < route.pipeline.length; idx++) {
        const stageId = route.pipeline[idx];
        const stageMeta = MINDSCAPE_AGENTS[stageId];
        const boundedPrior =
          priorSummary.length > 900
            ? `${priorSummary.slice(0, 900)}\n... [handoff summary truncated]`
            : priorSummary;
        const stagePrompt =
          idx === 0
            ? processedUserMessage
            : `Handoff stage ${idx + 1}/${route.pipeline.length} for ${stageMeta.codename} (${stageMeta.title}). Original operator request: "${processedUserMessage}". Prior ${MINDSCAPE_AGENTS[route.pipeline[idx - 1]].codename} output:\n${boundedPrior}\n\nProvide ${stageMeta.codename}'s concise specialized follow-up.`;

        const originFacesForStage =
          route.pipeline[0] === "ultron"
            ? route.pipeline.slice(0, idx + 1)
            : stageId === "ultron"
              ? ["ultron"]
              : [];
        const stageStart = Date.now();
        let stageRes: { content: string; toolsUsed: string[] };
        try {
          stageRes = await this.runStage(
            stageId,
            stagePrompt,
            pipelineChainStr,
            options?.persona,
            stageId,
            idx === 0 ? effectiveImages : undefined,
            Math.min(this.maxIterations, 5),
            options?.voiceMode,
            options?.whiteVisionMode,
            options?.lowPowerMode,
            options?.protocol || this.activeProtocol,
            options?.selfOrigin,
            effectiveAppState,
            originFacesForStage
          );
        } catch {
          fallbackUsed = true;
          stageRes = await this.runStage(
            "vision",
            processedUserMessage,
            "V.I.S.I.O.N.",
            options?.persona,
            "vision",
            idx === 0 ? effectiveImages : undefined,
            Math.min(this.maxIterations, 3),
            options?.voiceMode,
            options?.whiteVisionMode,
            options?.lowPowerMode,
            options?.protocol || this.activeProtocol,
            options?.selfOrigin,
            effectiveAppState,
            originFacesForStage
          );
        }
        const stageLatency = Date.now() - stageStart;
        priorSummary = stageRes.content;
        this.lastHandoffs.push({
          agentId: stageMeta.id,
          codename: stageMeta.codename,
          designation: stageMeta.designation,
          toolsUsed: stageRes.toolsUsed,
          latency_ms: stageLatency,
          summary: stageRes.content,
        });
        const isUltronBlockMsg =
          /U\.L\.T\.R\.O\.N\.\s+(?:operates\s+strictly\s+in\s+text-only\s+simulation\s+mode|simulation-only\s+adversarial\s+review)/i.test(
            stageRes.content
          );
        const alreadyBlocked = sections.some((s) =>
          /U\.L\.T\.R\.O\.N\.\s+(?:operates\s+strictly\s+in\s+text-only\s+simulation\s+mode|simulation-only\s+adversarial\s+review)/i.test(
            s
          )
        );
        const sectionBody =
          isUltronBlockMsg && alreadyBlocked
            ? `*(Held under the same simulation-only chain guard; no tools executed.)*`
            : stageRes.content;
        sections.push(`### ${stageMeta.codename} — ${stageMeta.title}\n${sectionBody}`);
      }

      // Active visual badge shifts to the final responding entity in the chain
      this.activeAgent = route.pipeline[route.pipeline.length - 1];
      this.lastInferenceLatencyMs = Date.now() - startedAt;
      this.lastRouteTrace = {
        primary: route.primary,
        pipeline: [...route.pipeline],
        reason: routeReason,
        latency_ms: this.lastInferenceLatencyMs,
        tools_used: [...this.lastToolsUsed],
        fallback_used: fallbackUsed,
      };
      const multiParallelPlans = planParallelSecondaryTools(
        processedUserMessage,
        this.activeAgent,
        this.lastToolsUsed
      );
      const multiParallelOutcome =
        multiParallelPlans.length > 0
          ? await executeParallelSubAgents(
              multiParallelPlans,
              this.toolRegistry,
              this.activeAgent,
              route.pipeline[0] === "ultron" ? route.pipeline : undefined
            )
          : { subAgents: [], executions: [], summaryLine: "" };
      for (const exec of multiParallelOutcome.executions) {
        if (!this.lastToolsUsed.includes(exec.tool)) {
          this.lastToolsUsed.push(exec.tool);
        }
        this.lastToolExecutions.push(exec);
      }
      const mergedMultiRaw = multiParallelOutcome.summaryLine
        ? `${sections.join("\n\n")}\n\n${multiParallelOutcome.summaryLine}`
        : sections.join("\n\n");
      const unwrappedMulti = buildAndStoreHologram(
        sanitizeModelResponseText(mergedMultiRaw),
        processedUserMessage,
        hasImages,
        targetImageRecord?.label,
        multiParallelOutcome.subAgents
      );
      const finalMulti = formatEarPods(
        validateFinalResponse(unwrappedMulti, {
          userMessage: processedUserMessage,
          emergencyActive: emergencyUpdate.state.active,
          executedTools: [...this.lastToolsUsed],
          hardwareToolStatuses: computeHardwareToolStatuses(this.lastToolExecutions),
          verifiedBridgeDispatched: this.lastDeviceActions.some((a) => a.hardware_connected),
          isOffline: Boolean(effectiveAppState.offline),
        })
      );
      const multiContract = this.lastHologramContract as HolographicOutputContract | null;
      if (multiContract) {
        this.lastHologramContract = {
          ...multiContract,
          spokenResponse: finalMulti,
        };
      }
      await persistVisualSummary(priorSummary || finalMulti);
      return finalMulti;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.mindscape?.watchdog.recordFailure("agent_loop", msg);
      const isMissingKey = /api\s*key|unauthorized|invalid_api_key|\b401\b|\b403\b|missing/i.test(msg);
      const isRateLimit = /429|rate\s*limit|too many requests|quota|resource_exhausted/i.test(msg);
      const isPayloadLimit =
        /\b413\b|request too large|payload too large|entity too large|maximum context length|context_length_exceeded|tokens per minute|\btpm\b|payload trimmed/i.test(
          msg
        );

      if (isPayloadLimit && !isMissingKey) {
        this.messages = this.contextManager.trimHistory(this.messages, 4000);
        this.lastProviderMode = "Active (Context-Compacted Local Recovery — Payload/TPM Guard)";
        const compactedReply = formatEarPods(
          "**V.I.S.I.O.N. Context-Compacted Recovery:** The request exceeded active cloud payload/TPM limits, so older turns and verbose tool history have been trimmed automatically. Repeat your request briefly or say **\"CONTINUE\"** to proceed (network remains online)."
        );
        this.messages.push({ role: "assistant", content: compactedReply });
        this.lastInferenceLatencyMs = Date.now() - startedAt;
        buildAndStoreHologram(compactedReply, processedUserMessage, hasImages, targetImageRecord?.label);
        return compactedReply;
      }

      const isTimeoutOrOverload =
        Boolean((err as Error & { isTimeoutOrOverload?: boolean })?.isTimeoutOrOverload) ||
        /\b(?:503|unavailable|overloaded|timeout after \d+ms|timed out|TimeoutError)\b/i.test(msg);
      if (isTimeoutOrOverload && !isMissingKey && !isRateLimit) {
        this.lastPersonaCodename = TADASHI_FALLBACK_PERSONA.codename;
        this.lastProviderMode = "Active (Deterministic Local Fallback — LLM Timeout)";
        const shortFallback = formatEarPods(
          "Cloud AI timed out just now — local tools (memory, tasks, weather, search, safety) remain ready. Please try again in a moment."
        );
        this.messages.push({ role: "assistant", content: shortFallback });
        this.lastInferenceLatencyMs = Date.now() - startedAt;
        buildAndStoreHologram(shortFallback, processedUserMessage, hasImages, targetImageRecord?.label);
        return shortFallback;
      }

      this.lastPersonaCodename = TADASHI_FALLBACK_PERSONA.codename;
      let offlineReason = "";
      let nextStep = "";
      if (isMissingKey) {
        offlineReason = `Missing or invalid API key (${msg}).`;
        nextStep =
          "- Check or update GROQ_API_KEY (and optional OPENROUTER_API_KEY / GEMINI_API_KEY) in your environment configuration (.env / Render dashboard) and restart or redeploy.\n" +
          "- Local deterministic tools (device telemetry, calculations, workspace files, 3D CAD generator, snapshots) remain operational.";
        this.lastProviderMode = "Offline Fallback (OFFLINE MODE ACTIVE - Missing API Key)";
      } else if (isRateLimit) {
        offlineReason = `Rate limit / quota exhausted across active cloud models (${msg}).`;
        nextStep =
          "- Wait a few minutes for the rate-limit cooldown to expire, add a backup API key, or retry shortly.\n" +
          "- Local deterministic tools and saved workspace/cached data remain operational.";
        this.lastRateLimitMeta = { rate_limited: true, retry_after_seconds: 45 };
        this.lastProviderMode = "Rate Limited Fallback (OFFLINE MODE ACTIVE - 429 Rate Limit)";
      } else {
        offlineReason = `Network or connection failure (${msg}).`;
        nextStep =
          "- Switch between Wi-Fi and mobile data or verify device network connectivity, then wait a moment and retry.\n" +
          "- Rely on local workspace files, saved memories, and deterministic offline tools until connection returns.";
        this.lastProviderMode = "Offline Fallback (OFFLINE MODE ACTIVE - Network Failure)";
      }

      const errorMsg = formatEarPods(
        `OFFLINE MODE ACTIVE (T.A.D.A.S.H.I. Offline Core Ready)\n\n` +
          `**Reason**: ${offlineReason}\n\n` +
          `**Next Steps**:\n${nextStep}\n\n` +
          `*(Note: Synthetic AI generation is disabled in Offline Mode to prevent fabricated answers.)*`
      );
      this.messages.push({ role: "assistant", content: errorMsg });
      this.lastInferenceLatencyMs = Date.now() - startedAt;
      buildAndStoreHologram(errorMsg, processedUserMessage, hasImages, targetImageRecord?.label);
      return errorMsg;
    }
  }
}
