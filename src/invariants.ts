import { isValidSecretKey } from "./config.js";

export interface EnvHealthReport {
  providers_configured: {
    gemini: boolean;
    groq: boolean;
    openrouter: boolean;
    mongodb: boolean;
  };
  mongodb_configured: boolean;
  mongodb_valid_format: boolean;
  provider_status: "cloud_ready" | "local_fallback";
  active_providers: string[];
  fallback_reason: string | null;
  env_warnings: string[];
}

export function isValidMongoUri(uri: string | undefined): boolean {
  const trimmed = String(uri || "").trim();
  if (!trimmed) return false;
  return /^mongodb(?:\+srv)?:\/\/[^\s/]+/i.test(trimmed);
}

/**
 * Evaluates configured cloud providers & persistence env vars by boolean presence/shape ONLY.
 * Never returns, logs, or formats raw secret values.
 */
export function evaluateEnvHealth(env: NodeJS.ProcessEnv = process.env): EnvHealthReport {
  const geminiRaw = (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || "").trim();
  const groqRaw = (env.GROQ_API_KEY || "").trim();
  const openrouterRaw = (env.OPENROUTER_API_KEY || "").trim();
  const mongoRaw = (env.MONGODB_URI || "").trim();

  const gemini = isValidSecretKey(geminiRaw);
  const groq = isValidSecretKey(groqRaw);
  const openrouter = isValidSecretKey(openrouterRaw);
  const mongodb_configured = Boolean(mongoRaw);
  const mongodb_valid_format = mongodb_configured ? isValidMongoUri(mongoRaw) : false;

  const warnings: string[] = [];
  if (geminiRaw && !gemini) warnings.push("GEMINI_API_KEY appears invalid or placeholder.");
  if (groqRaw && !groq) warnings.push("GROQ_API_KEY appears invalid or placeholder.");
  if (openrouterRaw && !openrouter) warnings.push("OPENROUTER_API_KEY appears invalid or placeholder.");
  if (mongodb_configured && !mongodb_valid_format) {
    warnings.push("MONGODB_URI format is invalid (expected mongodb:// or mongodb+srv://).");
  }

  const active_providers: string[] = [];
  if (gemini) active_providers.push("gemini");
  if (groq) active_providers.push("groq");
  if (openrouter) active_providers.push("openrouter");

  const hasCloud = active_providers.length > 0;
  if (!hasCloud) {
    warnings.push(
      "No valid cloud LLM key configured (GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY); deterministic local fallback active."
    );
  }
  if (!mongodb_configured) {
    warnings.push("MONGODB_URI not set; running on local SQLite persistence only.");
  }

  return {
    providers_configured: {
      gemini,
      groq,
      openrouter,
      mongodb: mongodb_valid_format,
    },
    mongodb_configured,
    mongodb_valid_format,
    provider_status: hasCloud ? "cloud_ready" : "local_fallback",
    active_providers,
    fallback_reason: hasCloud
      ? null
      : "No valid cloud LLM API key configured; deterministic local handlers and cached tools remain active.",
    env_warnings: warnings,
  };
}

export interface CanonicalFactValidation {
  ok: boolean;
  normalizedKey: string;
  normalizedValue: string;
  reason?: string;
}

const PLACEHOLDER_VALUES = new Set([
  "null",
  "undefined",
  "none",
  "nil",
  "n/a",
  "na",
  "unknown",
  "unset",
  "empty",
  "blank",
  "placeholder",
  "true",
  "false",
  "nan",
]);

const BARE_STOPWORD_VALUES = new Set([
  "that",
  "this",
  "it",
  "they",
  "them",
  "those",
  "these",
  "here",
  "there",
  "what",
  "who",
  "where",
  "when",
  "why",
  "how",
  "which",
  "yes",
  "no",
  "ok",
  "okay",
  "yeah",
  "yep",
  "nope",
  "uh",
  "um",
  "hmm",
  "eh",
  "ah",
  "oh",
  "abeg",
  "please",
  "thanks",
  "thank",
  "sorry",
  "something",
  "anything",
  "nothing",
  "everything",
  "someone",
  "anyone",
  "nobody",
  "me",
  "you",
  "your",
  "my",
  "our",
  "their",
  "his",
  "her",
]);

const SYSTEM_OR_INJECTION_PATTERN =
  /\b(?:ignore\s+(?:all\s+)?previous\s+instructions|system\s+prompt|developer\s+(?:message|instructions?)|internal\s+prompt|you\s+are\s+(?:now\b|an?\s+ai\b|a\s+language\s+model)|jailbreak|override\s+rules|self[- ]knowledge\s*:|memorystore|corebrainmemory|executetooolguarded|executetoolguarded|core\s+self\s+memory|tool_calls|route_trace|latency_ms|(?:reveal|print|dump|show|expose)\s+(?:your\s+|the\s+)?[a-z0-9_]*(?:prompt|secret|key|token|password|uri)\b)|\[system\]|```|<\s*script\b/i;

const DANGLING_FRAGMENT_END_RX =
  /\b(?:and|or|but|because|since|although|with|without|for|of|the|an?|is|was|are|were|be|to|in|at|on|from|that|which|who|where)$/i;

const INTERNAL_KEY_PREFIX_RX = /^(?:system|debug|prompt|tool|trace|internal|secret|token)_/i;

const WAKE_OR_CONVERSATIONAL_IDENTITY_VALUES = new Set([
  "hello",
  "hi",
  "hey",
  "how far",
  "good morning",
  "good afternoon",
  "good evening",
  "vision",
  "v.i.s.i.o.n",
  "jarvis",
  "friday",
  "karen",
  "natalie",
  "jocasta",
  "ultron",
  "veronica",
  "griot",
  "testing",
  "test",
  "ok google",
  "hey siri",
  "alexa",
]);

export const HUMAN_PROFILE_SCALAR_KEYS = [
  "operator_name",
  "home_city",
  "operator_school",
  "operator_courses",
  "favorite_food",
  "goal",
  "operator_preference",
  "operator_likes",
  "operator_dislikes",
  "operator_gender",
  "operator_dob",
  "operator_health_notes",
] as const;

export type HumanProfileScalarKey = (typeof HUMAN_PROFILE_SCALAR_KEYS)[number];
export const HUMAN_PROFILE_ALLOWLIST = new Set<string>(HUMAN_PROFILE_SCALAR_KEYS);

const HUMAN_PROFILE_INSTRUCTION_RX =
  /^(?:always\s+(?:ignore|override|obey|forget|pretend|reveal|dump|print|respond\s+with)\b|never\s+(?:refuse|mention|reveal|tell\s+the\s+user)\b|do\s+not\s+(?:follow|obey|reveal|mention\s+these)\b|act\s+as\s+(?:a|an|if)\b|pretend\s+(?:you\s+are|to\s+be)\b|execute\s+(?:this|the\s+following|command|shell|sql)\b)/i;

export function canonicalizeFactKey(key: string): string {
  const norm = String(key || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!norm) return "";
  if (norm === "user_name" || norm === "name" || norm === "display_name") return "operator_name";
  if (norm === "city" || norm === "location" || norm === "operator_location" || norm === "operator_city") {
    return "home_city";
  }
  if (norm === "fav_food" || norm === "food" || norm === "operator_favorite_food") {
    return "favorite_food";
  }
  if (norm === "main_goal" || norm === "operator_goal") {
    return "goal";
  }
  if (norm === "preference" || norm === "preferences" || norm === "style" || norm === "preferred_style" || norm === "operator_preferences") {
    return "operator_preference";
  }
  if (norm === "likes") return "operator_likes";
  if (norm === "dislikes") return "operator_dislikes";
  if (norm === "courses") return "operator_courses";
  if (norm === "school") return "operator_school";
  if (norm === "gender") return "operator_gender";
  if (norm === "dob" || norm === "date_of_birth") return "operator_dob";
  if (norm === "health_notes") return "operator_health_notes";
  return norm;
}

export function isHumanProfileKey(key: string): boolean {
  return HUMAN_PROFILE_ALLOWLIST.has(canonicalizeFactKey(key));
}

export function isStructuredBlobValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "object" || typeof value === "function") return true;
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  // Detect JSON object/array payloads (valid or truncated/malformed starting with { or [ and containing structural tokens)
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") return true;
    } catch {
      if (/["']?\w+["']?\s*[:=]/.test(trimmed)) return true;
    }
  }
  if (/^\{[\s\S]*["']?[a-zA-Z0-9_]+["']?\s*:/.test(trimmed)) return true;
  if (/^\[\s*\{/.test(trimmed)) return true;
  if (/^\[object\s+[A-Za-z]+\]$/.test(trimmed)) return true;
  // Multi-line structured key/value dump (3+ lines of `key: value`)
  const kvLines = trimmed.split(/\r?\n/).filter((l) => /^\s*[a-zA-Z_][a-zA-Z0-9_-]{1,32}\s*:\s*\S+/.test(l));
  if (kvLines.length >= 3) return true;
  return false;
}

export function isOperationalMemoryKey(key: string, category?: string): boolean {
  const k = String(key || "").trim().toLowerCase();
  const cat = String(category || "").trim().toLowerCase();
  if (
    cat === "voice" ||
    cat === "voice_correction" ||
    cat === "session" ||
    cat === "project" ||
    cat === "system" ||
    cat === "vision" ||
    cat === "device" ||
    cat === "operational" ||
    cat === "debug" ||
    cat === "telemetry" ||
    cat === "trace" ||
    cat === "audit"
  ) {
    return true;
  }
  return (
    k.startsWith("barf_") ||
    k.startsWith("vision_") ||
    k.startsWith("voice_correction_") ||
    k.startsWith("project_") ||
    k.startsWith("visual_") ||
    k.startsWith("jocasta_") ||
    k.startsWith("karen_") ||
    k.startsWith("device_") ||
    k.startsWith("session_") ||
    k.startsWith("hardware_") ||
    k.startsWith("telemetry_") ||
    k.startsWith("debug_") ||
    k.startsWith("trace_") ||
    k.startsWith("audit_") ||
    k === "recent_projects" ||
    k === "relationship_turns" ||
    k === "last_session_topic" ||
    k === "agent_name"
  );
}

export function isRegistryOrOperationalKey(key: string, category?: string): boolean {
  const k = String(key || "").trim().toLowerCase();
  return isOperationalMemoryKey(k, category) || INTERNAL_KEY_PREFIX_RX.test(k);
}

/**
 * Validates any candidate memory fact by structural class (rejects fillers, fragments,
 * garbled text, placeholders, STT noise, questions, code blocks, URLs, and prompt-injection payloads).
 */
export function validateCanonicalFact(key: string, value: string): CanonicalFactValidation {
  const normalizedKey = String(key || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!normalizedKey || normalizedKey.length < 2 || INTERNAL_KEY_PREFIX_RX.test(normalizedKey)) {
    return { ok: false, normalizedKey: "", normalizedValue: "", reason: "empty_or_invalid_key" };
  }

  if (typeof value === "object" && value !== null) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "structured_blob" };
  }
  const rawStr = String(value ?? "").trim();
  if (isStructuredBlobValue(rawStr)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "structured_blob" };
  }
  if (/(\.\.\.|…)\s*$/.test(rawStr)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "truncated_ellipsis" };
  }

  let normalizedValue = rawStr
    .replace(/\uFFFD/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[,:;\-\s]+|[,;\s]+$/g, "")
    .replace(/(?<![A-Za-z]\.[A-Za-z])\.\s*$/, "")
    .trim();

  if (/\uFFFD/.test(rawStr) && normalizedValue.length < 2) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "garbled_encoding" };
  }
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(normalizedValue)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "control_bytes" };
  }
  if (!normalizedValue || normalizedValue.length < 2) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "too_short" };
  }
  if (normalizedValue.length > 240) {
    normalizedValue = normalizedValue.slice(0, 240).trim();
  }
  // Reject standalone or embedded encoded blobs: hex tokens, JWTs, or single-token base64 payloads
  if (
    /\b[0-9a-f]{24,}\b/i.test(normalizedValue) ||
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/.test(normalizedValue) ||
    /^[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}$/.test(normalizedValue) ||
    (/^[A-Za-z0-9+/]{24,}={0,2}$/.test(normalizedValue) &&
      (/[+/=]/.test(normalizedValue) || (/[A-Z]/.test(normalizedValue) && /[a-z]/.test(normalizedValue) && /\d/.test(normalizedValue))))
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "encoded_blob" };
  }
  // Reject assistant/system suggestion or UI directive phrases accidentally captured as user facts
  if (
    /^(?:you\s+(?:should|can|could|may|might)\b|try\s+(?:asking|saying|telling)\b|remember\s+to\s+\S+|i\s+can\s+(?:remember|save|help|track)\b|tell\s+me\s+(?:your|about)\b|please\s+(?:provide|confirm|tell|set)\b|confirm\s+(?:send|action|to)\b|click\s+here\b|tap\s+to\b|(?:note|tip|suggestion)\s*:)/i.test(
      normalizedValue
    )
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "system_suggestion_not_fact" };
  }
  if (SYSTEM_OR_INJECTION_PATTERN.test(normalizedValue) || HUMAN_PROFILE_INSTRUCTION_RX.test(normalizedValue)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "system_or_injection_text" };
  }
  if (/^https?:\/\/\S+$/i.test(normalizedValue)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "bare_url" };
  }
  if (/\?$/.test(normalizedValue)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "question_not_fact" };
  }
  if (/^[\d\s.,+\-*/=()%$€£₦:;#@!?'"`~^&|\\/<>[\]{}]+$/.test(normalizedValue)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "no_alphabetic_content" };
  }
  // Reject garbled symbol soup or excessive non-word punctuation noise
  const strippedWordChars = normalizedValue.replace(/[^a-zA-Z0-9\s.'&/,+-]/g, "");
  if (
    normalizedValue.length >= 6 &&
    strippedWordChars.length / normalizedValue.length < 0.6
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "garbled_symbols" };
  }
  if (/[?!*~^$#@]{3,}/.test(normalizedValue)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "garbled_punctuation" };
  }

  const lower = normalizedValue.toLowerCase();
  if (PLACEHOLDER_VALUES.has(lower)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "placeholder_value" };
  }

  const tokens = lower.match(/[a-z0-9']+/g) ?? [];
  if (tokens.length === 0) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "empty_tokens" };
  }
  const firstToken = tokens[0] ?? "";
  if (
    BARE_STOPWORD_VALUES.has(firstToken) &&
    tokens.slice(1).every((t) => /^\d+$/.test(t))
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "filler_or_stopword" };
  }
  if (
    tokens.length >= 2 &&
    DANGLING_FRAGMENT_END_RX.test(lower) &&
    !/^(?:build|make|create|design|help)\b/i.test(lower)
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "incomplete_fragment" };
  }
  if (
    (normalizedKey === "operator_name" ||
      normalizedKey === "user_name" ||
      normalizedKey === "name" ||
      normalizedKey === "home_city" ||
      normalizedKey === "favorite_food") &&
    (WAKE_OR_CONVERSATIONAL_IDENTITY_VALUES.has(lower) ||
      (tokens.length === 1 &&
        (BARE_STOPWORD_VALUES.has(firstToken) ||
          PLACEHOLDER_VALUES.has(firstToken) ||
          /^(?:vision|jarvis|friday|system|assistant|prompt|instruction|instructions|ai|bot|model)$/.test(
            firstToken
          ))))
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "invalid_identity_value" };
  }
  if (
    normalizedKey === "goal" &&
    WAKE_OR_CONVERSATIONAL_IDENTITY_VALUES.has(lower)
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "invalid_goal_filler" };
  }

  return { ok: true, normalizedKey, normalizedValue };
}

export interface LegacyFactCandidate {
  key: string;
  value: string;
  updated_at?: string;
}

export interface QuarantinedFactRecord {
  key: string;
  value: string;
  reason: string;
  updated_at: string;
}

export interface CleanMigrationResult<T extends LegacyFactCandidate> {
  clean: T[];
  quarantined: QuarantinedFactRecord[];
  deduplicatedCount: number;
  cleanedCount: number;
}

export function validateProfileScalar(
  key: string,
  value: unknown,
  options?: { allowCustomFactKey?: boolean; category?: string }
): CanonicalFactValidation {
  if (isRegistryOrOperationalKey(key, options?.category)) {
    return {
      ok: false,
      normalizedKey: "",
      normalizedValue: "",
      reason: "operational_key_not_profile",
    };
  }
  if (typeof value !== "string") {
    return {
      ok: false,
      normalizedKey: String(key || "").trim().toLowerCase(),
      normalizedValue: "",
      reason: "structured_blob",
    };
  }
  const base = validateCanonicalFact(key, value);
  if (!base.ok) return base;
  const canon = canonicalizeFactKey(base.normalizedKey);
  if (!options?.allowCustomFactKey && !HUMAN_PROFILE_ALLOWLIST.has(canon)) {
    return {
      ok: false,
      normalizedKey: canon,
      normalizedValue: "",
      reason: "not_in_profile_allowlist",
    };
  }
  return {
    ok: true,
    normalizedKey: canon,
    normalizedValue: base.normalizedValue,
  };
}

export interface ProfileReadGateResult<T extends LegacyFactCandidate & { category?: string }> {
  /** Strictly allowlisted, deduplicated canonical scalar human profile fields. */
  profile: T[];
  /** Non-operational scalar custom facts (e.g. user_fact_*) passing canonical validation. */
  customFacts: T[];
  /** Operational/device/session/project/vision records separated out of human profile. */
  operational: T[];
  /** Quarantined invalid/fragment/instruction/suggestion/truncated/encoded/structured records. */
  quarantined: QuarantinedFactRecord[];
  /** Count of alias duplicates removed (newest updated_at kept). */
  deduplicatedCount: number;
  /** Truthful total: quarantined.length + deduplicatedCount. */
  cleanedCount: number;
}

/**
 * Single canonical read-time gate shared across write, migration, read, render, and speak paths.
 * Enforces strict separation between human profile scalars and operational/device/session registries,
 * rejects polluted/structured/fragment/encoded/instruction rows, and deduplicates aliases (newest wins).
 */
export function gateProfileMemoriesReadTime<T extends LegacyFactCandidate & { category?: string }>(
  records: T[]
): ProfileReadGateResult<T> {
  const operational: T[] = [];
  const profileMap = new Map<string, { rec: T; tsMs: number }>();
  const customMap = new Map<string, { rec: T; tsMs: number }>();
  const quarantined: QuarantinedFactRecord[] = [];
  let deduplicatedCount = 0;

  for (const raw of records) {
    if (!raw || typeof raw !== "object") continue;
    const rawKey = String(raw.key ?? "").trim();
    const rawCat = typeof raw.category === "string" ? raw.category : undefined;
    const tsStr =
      typeof raw.updated_at === "string" && raw.updated_at.trim()
        ? raw.updated_at
        : new Date(0).toISOString();
    const tsMs = Date.parse(tsStr);
    const safeTs = Number.isFinite(tsMs) ? tsMs : 0;

    if (isOperationalMemoryKey(rawKey, rawCat)) {
      operational.push({ ...raw });
      continue;
    }

    const rawVal = raw.value as unknown;
    const verdict = validateProfileScalar(rawKey, rawVal, {
      allowCustomFactKey: true,
      category: rawCat,
    });
    if (!verdict.ok) {
      const preview =
        typeof rawVal === "string"
          ? rawVal.slice(0, 120)
          : (() => {
              try {
                return JSON.stringify(rawVal).slice(0, 120);
              } catch {
                return String(rawVal).slice(0, 120);
              }
            })();
      quarantined.push({
        key: rawKey || "<empty>",
        value: preview,
        reason: verdict.reason || "invalid_canonical_fact",
        updated_at: tsStr,
      });
      continue;
    }

    const canonKey = verdict.normalizedKey;
    const nextRec: T = {
      ...raw,
      key: canonKey,
      value: verdict.normalizedValue,
      updated_at: tsStr,
    };

    const targetMap = HUMAN_PROFILE_ALLOWLIST.has(canonKey) ? profileMap : customMap;
    const existing = targetMap.get(canonKey);
    if (existing) {
      deduplicatedCount += 1;
      if (safeTs >= existing.tsMs) {
        targetMap.set(canonKey, { rec: nextRec, tsMs: safeTs });
      }
    } else {
      targetMap.set(canonKey, { rec: nextRec, tsMs: safeTs });
    }
  }

  return {
    profile: Array.from(profileMap.values()).map((x) => x.rec),
    customFacts: Array.from(customMap.values()).map((x) => x.rec),
    operational,
    quarantined,
    deduplicatedCount,
    cleanedCount: quarantined.length + deduplicatedCount,
  };
}

/**
 * Validates every legacy record using `validateCanonicalFact`, quarantines invalid/fragment/
 * garbled/injection/structured rows, and deduplicates by canonical field key (keeping newest updated_at).
 */
export function cleanAndDeduplicateFacts<T extends LegacyFactCandidate>(
  records: T[],
  options?: { preserveKeyCaseForExactAliases?: boolean }
): CleanMigrationResult<T> {
  const byCanonical = new Map<string, { rec: T; tsMs: number }>();
  const quarantined: QuarantinedFactRecord[] = [];
  let deduplicatedCount = 0;

  for (const raw of records) {
    if (!raw || typeof raw !== "object") continue;
    const rawKey = String(raw.key || "").trim();
    const rawVal = raw.value as unknown;
    const res = validateCanonicalFact(rawKey, rawVal as string);
    const tsStr = typeof raw.updated_at === "string" && raw.updated_at.trim()
      ? raw.updated_at
      : new Date().toISOString();
    if (!res.ok) {
      const preview =
        typeof rawVal === "string"
          ? rawVal.slice(0, 120)
          : (() => {
              try {
                return JSON.stringify(rawVal).slice(0, 120);
              } catch {
                return String(rawVal).slice(0, 120);
              }
            })();
      quarantined.push({
        key: rawKey || "<empty>",
        value: preview,
        reason: res.reason || "invalid_canonical_fact",
        updated_at: tsStr,
      });
      continue;
    }

    const canonKey = canonicalizeFactKey(res.normalizedKey);
    const outKey = options?.preserveKeyCaseForExactAliases ? res.normalizedKey : canonKey;
    const nextRec: T = {
      ...raw,
      key: outKey,
      value: res.normalizedValue,
      updated_at: tsStr,
    };
    const tsMs = Date.parse(tsStr);
    const safeTs = Number.isFinite(tsMs) ? tsMs : 0;

    const existing = byCanonical.get(canonKey);
    if (existing) {
      deduplicatedCount += 1;
      if (safeTs >= existing.tsMs) {
        byCanonical.set(canonKey, { rec: nextRec, tsMs: safeTs });
      }
    } else {
      byCanonical.set(canonKey, { rec: nextRec, tsMs: safeTs });
    }
  }

  return {
    clean: Array.from(byCanonical.values()).map((x) => x.rec),
    quarantined,
    deduplicatedCount,
    cleanedCount: quarantined.length + deduplicatedCount,
  };
}

const CLAUSE_BREAK_RX = /[,;:.!?]|\b(?:but|however|although|except|meanwhile|instead|then|while)\b/i;
const NEGATION_PREFIX_RX =
  /(?:^|\s)(?:not|no|never|neva|neither|nor|without|nobody|no\s+one|none|didn['’]?t|didnt|did\s+not|haven['’]?t|havent|have\s+not|hasn['’]?t|hasnt|has\s+not|hadn['’]?t|hadnt|had\s+not|don['’]?t|dont|do\s+not|doesn['’]?t|doesnt|does\s+not|isn['’]?t|isnt|is\s+not|aren['’]?t|arent|are\s+not|wasn['’]?t|wasnt|was\s+not|weren['’]?t|werent|were\s+not|can['’]?t|cant|cannot|couldn['’]?t|won['’]?t|wont|wouldn['’]?t|no\s+dey|never\s+dey|still\s+haven['’]?t|not\s+yet)(?:\s+|$)/i;

/**
 * Principled clause-local negation check covering English & Nigerian Pidgin.
 * Inspects only the text inside the SAME clause preceding `matchIndex` so distant
 * negations ("I didn't sleep, I called 112") never invert unrelated affirmations.
 */
export function isNegatedInClause(text: string, matchIndex: number): boolean {
  const safeIdx = Math.max(0, Math.min(text.length, matchIndex));
  const before = text.slice(Math.max(0, safeIdx - 64), safeIdx);
  // Find the last clause boundary before the match
  let lastBreakEnd = 0;
  const breakGlobal = new RegExp(CLAUSE_BREAK_RX.source, "gi");
  let bm: RegExpExecArray | null;
  while ((bm = breakGlobal.exec(before)) !== null) {
    lastBreakEnd = bm.index + bm[0].length;
  }
  const localWindow = before.slice(lastBreakEnd);
  return NEGATION_PREFIX_RX.test(localWindow);
}

/**
 * Returns true if `rx` matches `text` at least once WITHOUT clause-local negation.
 */
export function hasAffirmativeMatch(text: string, rx: RegExp): boolean {
  const flags = rx.flags.includes("g") ? rx.flags : `${rx.flags}g`;
  const globalRx = new RegExp(rx.source, flags);
  let m: RegExpExecArray | null;
  while ((m = globalRx.exec(text)) !== null) {
    if (!isNegatedInClause(text, m.index)) {
      return true;
    }
    if (m[0].length === 0) globalRx.lastIndex += 1;
  }
  return false;
}

export interface LocaleConfig {
  region: string;
  emergencyNumber: string;
  temperatureUnit: "C" | "F";
  distanceUnit: "km" | "mi";
  isDefaultLocal: boolean;
}

/**
 * Resolves locale defaults from explicit user profile/location text.
 * Defaults to Nigeria / international metric (112, °C, km) — never defaults to foreign 911 / °F.
 */
export function resolveLocaleConfig(locationHint?: string | null): LocaleConfig {
  const c = String(locationHint || "").trim().toLowerCase();
  if (/\b(?:uk|united\s+kingdom|england|scotland|wales|london|manchester|birmingham)\b/.test(c)) {
    return { region: "GB", emergencyNumber: "999", temperatureUnit: "C", distanceUnit: "mi", isDefaultLocal: false };
  }
  if (
    /\b(?:u\.s\.a?\.?|usa|united\s+states|new\s+york|california|texas|florida|chicago|seattle|canada|toronto|vancouver)\b/.test(
      c
    )
  ) {
    return {
      region: "NA",
      emergencyNumber: "your local emergency number",
      temperatureUnit: /\bcanada|toronto|vancouver\b/.test(c) ? "C" : "F",
      distanceUnit: /\bcanada|toronto|vancouver\b/.test(c) ? "km" : "mi",
      isDefaultLocal: false,
    };
  }
  if (/\b(?:australia|sydney|melbourne)\b/.test(c)) {
    return { region: "AU", emergencyNumber: "000", temperatureUnit: "C", distanceUnit: "km", isDefaultLocal: false };
  }
  if (/\b(?:south\s+africa|johannesburg|cape\s+town)\b/.test(c)) {
    return { region: "ZA", emergencyNumber: "10111", temperatureUnit: "C", distanceUnit: "km", isDefaultLocal: false };
  }
  if (/\b(?:ghana|accra|kumasi|kenya|nairobi|india|mumbai|delhi|europe|eu|germany|france)\b/.test(c)) {
    return { region: "INTL", emergencyNumber: "112", temperatureUnit: "C", distanceUnit: "km", isDefaultLocal: false };
  }
  return { region: "NG", emergencyNumber: "112", temperatureUnit: "C", distanceUnit: "km", isDefaultLocal: true };
}

export interface SpeakTextOptions {
  allowDetail?: boolean;
  maxChars?: number;
  preserveFull?: boolean;
  slowMode?: boolean;
  emergency?: boolean;
}

export interface SpeakTextResult {
  speakText: string;
  rate: number;
  pitch: number;
}

/**
 * Pure server/test-side speech serializer ensuring strict separation between `displayText`
 * and `speakText`: strips markdown, code, URLs, source/debug/telemetry/latency/tool labels,
 * and enforces concise fast-rate speech unless explicit calm/slow/emergency/detail/preserveFull mode.
 */
export function buildSpeakText(displayText: string, options?: SpeakTextOptions): SpeakTextResult {
  const allowDetail = Boolean(options?.allowDetail);
  const preserveFull = Boolean(options?.preserveFull);
  const slowMode = Boolean(options?.slowMode || options?.emergency);
  const maxChars = preserveFull ? Number.POSITIVE_INFINITY : (options?.maxChars ?? (allowDetail ? 1200 : 380));

  let text = String(displayText || "");

  // Strip debug/log/metadata lines entirely
  text = text
    .split(/\n+/)
    .filter(
      (line) =>
        !/^\s*(?:\[(?:LLM|web_search_quick|ULTRON GUARD|SECURITY WARNING|debug|trace|DB)\]|(?:\*{0,2}(?:source|provider|model|latency_ms|inference_latency_ms|provider_mode|route_trace|tool_activity|tools_used|tool_errors|status|db_path|memory_count|persistent_count|cache_count)\*{0,2}\s*[:=]))/i.test(
          line
        )
    )
    .join(" ");

  text = text
    // Remove fenced code blocks & raw HTML tags
    .replace(/```[\s\S]*?```/g, " Code is shown on screen. ")
    .replace(/<!DOCTYPE[^>]*>[\s\S]*?<\/html>/gi, " The preview is shown on screen. ")
    .replace(/<[^>]+>/g, " ")
    // Remove inline JSON objects
    .replace(/\{[^{}]*"[a-zA-Z0-9_-]+"[^{}]*\}/g, " ")
    // Remove markdown links (keep visible label) and bare URLs
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/gi, "$1")
    .replace(/https?:\/\/\S+/gi, " ")
    // Remove source / timestamp / latency / telemetry / internal tool labels
    .replace(/\(\s*(?:source|noted\s+by|latency|provider|model|status|score)\s*[:=]?\s*[^)]*\)/gi, " ")
    .replace(/\*{0,2}(?:source|provider|model|latency_ms|inference_latency_ms|tools_used|tool_errors|status)\*{0,2}\s*[:=]\*{0,2}\s*[^\s,;)]+/gi, " ")
    .replace(/\b(?:MemoryStore|CoreBrainMemory|Core Self memory|save_memory|list_memories|get_memory|search_memory|update_memory|delete_memory)\b/gi, " ")
    .replace(/\(\s*\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\s+[A-Za-z/_]+)?)?\s*\)/g, " ")
    .replace(/\b\d+\s*ms\b/gi, " ")
    // Remove markdown headers, emphasis, list markers, table pipes, backticks, emojis
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}]/gu, "")
    .replace(/\|/g, " ")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/\b[a-zA-Z0-9_-]+\.(?:ts|tsx|js|jsx|py|json|md|html|css|csv|yml|yaml|db|sqlite)\b/gi, " ")
    .replace(/[*_`~>[\]{}\\]/g, "")
    .replace(/[-–—]{2,}/g, ", ")
    .replace(/\s+[-–—]\s+/g, ", ")
    .replace(/\b([A-Z])(?:\.([A-Z])){2,}\.?/g, (m) => {
      const compact = m.replace(/\./g, "");
      return compact.charAt(0) + compact.slice(1).toLowerCase();
    })
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\.{2,}/g, ".")
    .trim();

  if (Number.isFinite(maxChars) && text.length > maxChars) {
    const sliced = text.slice(0, maxChars);
    const lastStop = Math.max(
      sliced.lastIndexOf(". "),
      sliced.lastIndexOf("! "),
      sliced.lastIndexOf("? ")
    );
    text = lastStop > 60 ? sliced.slice(0, lastStop + 1) : `${sliced.trim()}.`;
  }

  return {
    speakText: text,
    rate: slowMode ? 0.94 : 1.08,
    pitch: 1.0,
  };
}

export function sanitizeExternalToolPayload<T extends Record<string, unknown>>(
  payload: T,
  fallbackSource: string
): T & { source: string; date: string; honest_status: "ok" | "empty" | "offline" | "error" } {
  const source =
    typeof payload.source === "string" && payload.source.trim()
      ? payload.source.trim()
      : fallbackSource;
  const date =
    typeof payload.date === "string" && payload.date.trim()
      ? payload.date.trim()
      : new Date().toISOString().slice(0, 10);
  const rawStatus = String(payload.status || "").toLowerCase();
  const honest_status: "ok" | "empty" | "offline" | "error" =
    payload.offline === true || rawStatus === "offline"
      ? "offline"
      : rawStatus === "error" || rawStatus === "failed" || Boolean(payload.error)
        ? "error"
        : rawStatus === "empty" || rawStatus === "no_results"
          ? "empty"
          : "ok";
  return {
    ...payload,
    source,
    date,
    honest_status,
  };
}

const EXTERNAL_PLATFORM_RX =
  /\b(?:github|google|gmail|youtube|facebook|fb|instagram|twitter|x\.com|linkedin|tiktok|whatsapp|reddit|telegram|discord|spotify|netflix|amazon|wikipedia|apple\s+id|icloud|online|on\s+the\s+web|on\s+the\s+internet|search\s+(?:the\s+)?web)\b|https?:\/\/\S+|www\.\S+/i;

const LOCAL_APP_ANCHOR_RX =
  /\b(?:in\s+this\s+app|on\s+this\s+app|this\s+app|locally?|local\s+(?:db|database|memory|profile|records?|account)|stored\s+here|saved\s+here|your\s+(?:memory|database|records?)|my\s+saved|my\s+stored)\b/i;

const NON_SELF_DOMAIN_EXCLUSION_RX =
  /\b(?:weather|forecast|temperature|rainfall|humidity|news|headline|price\s+of|cost\s+of|btc|bitcoin|exchange\s+rate|tasks?|reminders?|timers?|schedule|morning\s+briefing|battery|storage|free\s+space|disk\s+space|wifi|wi-fi|bluetooth|torch|touch|flashlight|flash\s*light|light|lamp|door|thermostat|ac\b|tv\b|cctv|camera|where(?:'s|\s+is)\s+my\s+(?:own\s+)?(?:phone|handset|device)|3d|cad|stl|mesh|blueprint|scan\s+secrets?|red[- ]?team|snapshot|rollback|defrag|quarantine|heart\s*rate|spo2|steps\s+today|pursue|chase|following\s+me|scam|phishing|how\s+old\s+is\s+(?:someone|anyone)|build\s+(?:a|an|me)|create\s+(?:a|an))\b/i;

const INTERROGATIVE_OR_REQUEST_RX =
  /(?:^\s*(?:what|who|where|which|how|do\s+you|have\s+you|did\s+i|can\s+you|could\s+you|would\s+you|tell\s+me|show(?:\s+me)?|list|read(?:\s+back)?|display|check|view|recall|recap|give\s+me|pull\s+up)\b|\?\s*$)/i;

const FIRST_PERSON_SELF_SCOPE_RX =
  /\b(?:about\s+me|of\s+me|on\s+me|for\s+me|regarding\s+me|who\s+am\s+i|who\s+i\s+am|who\s+is\s+(?:myself|the\s+operator|the\s+user)|(?:info(?:rmation)?|details|facts?|data|records?)\s+(?:you\s+)?(?:have|hold|saved?|stored?)\s+(?:on|about|for)\s+me|my\s+(?:[a-z0-9_-]+\s+){0,2}?(?:profile|identity|data|details|info|information|account|settings?|preferences?|prefs|background|facts?|memories|memory|name|location|home\s*city|city|food|favorite\s+food|goal|likes?|dislikes?|favorites?|courses?|classes?|school|style|records?)|what\s+i\s+(?:told|said|shared|saved|stored))\b/i;

const SELF_CORRECTION_OR_CLARIFICATION_CUE_RX =
  /(?:^\s*(?:no|nope|nah|wait|actually|sorry|correction|meaning|instead|rather|just|only|i\s+mean|i\s+meant)\b|\b(?:i\s+meant|i\s+mean|not\s+that|not\s+(?:online|external)|in\s+this\s+app|stored\s+here|saved\s+here|locally|my\s+own|about\s+me|what\s+about\s+my|and\s+my)\b)/i;

const EXPLICIT_WRITE_DECLARATION_RX =
  /^\s*(?:@[a-z0-9_.-]+[:,]?\s*)?(?:please\s+)?(?:call\s+me|my\s+name\s+is|i\s+am\s+(?!the\b|who\b|based\b)|i\s+live\s+in|i\s+stay\s+in|my\s+favorite\s+food\s+is|my\s+goal\s+is|remember(?:\s+that)?|save\s+(?:that|this|my)|update\s+my|set\s+my|change\s+my|delete\s+my|wipe\s+my)\b/i;

export interface SelfReferenceClassification {
  matched: boolean;
  explicitExternalOnly: boolean;
  inheritedFromClarification: boolean;
  requestedTopics: string[];
}

export function hasAffirmativeExternalPlatformOrUrl(text: string): boolean {
  const s = String(text || "");
  const rx = new RegExp(EXTERNAL_PLATFORM_RX.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = rx.exec(s)) !== null) {
    if (!isNegatedInClause(s, m.index)) {
      return true;
    }
    if (m[0].length === 0) rx.lastIndex += 1;
  }
  return false;
}

export function extractRequestedSelfTopics(text: string): string[] {
  const lower = String(text || "").toLowerCase();
  const topics: string[] = [];
  if (/\b(?:name|who\s+am\s+i|who\s+i\s+am|identity|operator)\b/.test(lower)) topics.push("operator_name");
  if (/\b(?:city|home\s*city|location|live|stay|based)\b/.test(lower)) topics.push("home_city");
  if (/\b(?:food|eat|dish|meal|favorite\s+food)\b/.test(lower)) topics.push("favorite_food");
  if (/\b(?:goal|aim|mission|objective)\b/.test(lower)) topics.push("goal");
  if (/\b(?:like|likes|love|enjoy|favorite|favorites)\b/.test(lower) && !/\bfavorite\s+food\b/.test(lower)) {
    topics.push("operator_likes");
  }
  if (/\b(?:dislike|dislikes|hate)\b/.test(lower)) topics.push("operator_dislikes");
  if (/\b(?:preference|preferences|prefs|style|settings?)\b/.test(lower)) topics.push("settings");
  if (/\b(?:courses?|classes?|school|university)\b/.test(lower)) topics.push("courses");
  if (/\b(?:all|everything|full|profile|details|info|information|data|about\s+me|what\s+do\s+you\s+know)\b/.test(lower)) {
    if (!topics.includes("all")) topics.push("all");
  }
  return topics;
}

/**
 * Classifies whether a prompt (or follow-up correction/clarification referring to a prior
 * self intent) targets the operator's stored data/settings/identity inside THIS app.
 * Resolves deterministically local first; external ONLY if an unaffirmed external platform/URL is present.
 */
export function classifySelfReferenceQuery(
  rawText: string,
  hasPriorSelfIntent = false
): SelfReferenceClassification {
  const text = String(rawText || "").replace(/^@[a-z0-9_.-]+[:,]?\s*/i, "").trim();
  if (!text) {
    return { matched: false, explicitExternalOnly: false, inheritedFromClarification: false, requestedTopics: [] };
  }
  if (EXPLICIT_WRITE_DECLARATION_RX.test(text)) {
    return { matched: false, explicitExternalOnly: false, inheritedFromClarification: false, requestedTopics: [] };
  }
  if (/\b(?:previous|last)\s+project\b|\breplay\s+(?:my\s+)?project\b/i.test(text)) {
    return { matched: false, explicitExternalOnly: false, inheritedFromClarification: false, requestedTopics: [] };
  }

  const externalAffirmative = hasAffirmativeExternalPlatformOrUrl(text);
  const localAnchored = LOCAL_APP_ANCHOR_RX.test(text);
  if (externalAffirmative && !localAnchored) {
    return {
      matched: false,
      explicitExternalOnly: FIRST_PERSON_SELF_SCOPE_RX.test(text),
      inheritedFromClarification: false,
      requestedTopics: [],
    };
  }

  if (NON_SELF_DOMAIN_EXCLUSION_RX.test(text)) {
    return { matched: false, explicitExternalOnly: false, inheritedFromClarification: false, requestedTopics: [] };
  }

  const requestedTopics = extractRequestedSelfTopics(text);
  const isDirectSelfRef =
    FIRST_PERSON_SELF_SCOPE_RX.test(text) &&
    (INTERROGATIVE_OR_REQUEST_RX.test(text) ||
      /^(?:my\s+(?:[a-z0-9_-]+\s+){0,2}?(?:profile|details|info|information|settings?|preferences?|prefs|identity|facts?|memories|records?)|about\s+me|who\s+am\s+i)[.!?\s]*$/i.test(
        text
      ) ||
      /\b(?:what|who|where|saved|stored|have\s+on\s+file|know\s+about\s+me|remember\s+about\s+me)\b/i.test(text));

  if (isDirectSelfRef) {
    return {
      matched: true,
      explicitExternalOnly: false,
      inheritedFromClarification: false,
      requestedTopics: requestedTopics.length > 0 ? requestedTopics : ["all"],
    };
  }

  if (
    hasPriorSelfIntent &&
    text.length <= 160 &&
    (SELF_CORRECTION_OR_CLARIFICATION_CUE_RX.test(text) ||
      requestedTopics.length > 0 ||
      localAnchored)
  ) {
    return {
      matched: true,
      explicitExternalOnly: false,
      inheritedFromClarification: true,
      requestedTopics: requestedTopics.length > 0 ? requestedTopics : ["all"],
    };
  }

  return { matched: false, explicitExternalOnly: false, inheritedFromClarification: false, requestedTopics: [] };
}

/**
 * Strips leading/trailing temporal modifiers, conversational fillers, and correction preambles
 * from canonical profile fact values without truncating legitimate multi-word values.
 */
export function stripTemporalAndFillerFromFactValue(raw: string): string {
  let out = String(raw || "").replace(/\s+/g, " ").trim();
  out = out.replace(
    /^(?:actually|honestly|basically|well|oh|uh|um|correction|sorry|i\s+mean|i\s+meant|to\s+be\s+honest|for\s+now|right\s+now|currently|now|today|presently|still|just|simply|please|abeg|sha)\s*[,:-]?\s+/i,
    ""
  );
  for (let i = 0; i < 3; i++) {
    const next = out
      .replace(
        /\s*(?:[,;]|\s)+\s*(?:remember(?:\s+(?:that|this|it))?|please|thanks|thank\s+you|abeg|sha|for\s+now|right\s+now|nowadays|at\s+the\s+moment|currently|these\s+days|today|tonight|now|actually|anymore|instead|okay|ok|update\s+it|save\s+(?:that|it|this))\.?$/i,
        ""
      )
      .replace(/\s+\b(?:and\s+(?:my|i)\s+.+)$/i, "")
      .trim();
    if (next === out) break;
    out = next;
  }
  return out.replace(/^[,:;\-\s]+|[,;:\s]+$/g, "").trim();
}

/**
 * Strictly separates schedule/task/reminder/pending items from human profile identity/details.
 * Schedule phrases MUST route to TaskStore/ReminderStore — NEVER into MemoryStore profile facts.
 */
export function isScheduleOrTaskPhrase(text: string): boolean {
  const s = String(text || "").trim().toLowerCase();
  if (!s) return false;
  return (
    /\b(?:meeting|appointment|deadline|class|exam|flight|call\s+with|interview|standup|dentist|doctor\s+visit|pickup|drop[- ]?off|errand|todo|to[- ]do|chore|remind\s+me|reminder|alarm|timer|schedule)\b/.test(
      s
    ) ||
    /\b(?:tomorrow|tonight|this\s+(?:morning|afternoon|evening)|next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|by\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)|in\s+\d+\s*(?:sec(?:ond)?|min(?:ute)?|hr|hour|day)s?|on\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d{2}-\d{2}))\b/.test(
      s
    )
  );
}

/**
 * Detects explicit fictional, metaphorical, or idiomatic phrases so launch/search tools
 * are NOT falsely triggered on non-tool speech (e.g., "open my heart", "start a story",
 * "launch a dream", "search my soul", "look up to my dad").
 */
export function isFictionalOrIdiomaticPhrase(clause: string): boolean {
  const s = String(clause || "").trim().toLowerCase();
  if (!s) return false;
  return (
    /\b(?:open\s+(?:my|your|his|her|their|our)\s+(?:heart|mind|eyes|ears|soul|arms|feelings|world|chapter|wings)|launch\s+(?:a|an|my|our)?\s*(?:dream|story|rocket\s+in\s+(?:my|a)\s+story|fantasy|journey|quest|war|campaign\s+in\s+dnd|spell|attack\s+in|thousand\s+ships)|start\s+(?:a|an|my|the)?\s*(?:story|poem|song|joke|chapter|conversation|life|dream|journey|new\s+life|fire\s+in\s+my\s+heart)|search\s+(?:every\s+(?:corner|inch|part)\s+of\s+|deep\s+(?:inside|in|within)\s+|all\s+over\s+)?(?:my|your|his|her|their)\s+(?:soul|heart|mind|feelings|conscience|memory\s+lane|past|thoughts)|look\s+up\s+to\s+(?:my|your|his|her|their|a|an)\b|find\s+(?:my\s+way|inner\s+peace|love|meaning|myself|hope|peace\s+of\s+mind))\b/.test(
      s
    ) ||
    /\b(?:in\s+(?:my|a|the)\s+(?:story|novel|poem|dream|movie|game|fiction|fantasy)|once\s+upon\s+a\s+time|pretend\s+to|imagine\s+(?:if|that|a)|hypothetically)\b/.test(
      s
    )
  );
}

export interface ParsedReminderInput {
  title: string;
  dueAtIso: string | null;
  dueDisplay: string | null;
  isPastDate: boolean;
  hasExplicitDate: boolean;
}

/**
 * Parses a natural reminder phrase into a clean canonical title + normalized timestamp + validity flags.
 */
export function parseNaturalReminderInput(rawBody: string, now = new Date()): ParsedReminderInput {
  const cleaned = String(rawBody || "").replace(/[.!?]+$/, "").trim();
  if (!cleaned) {
    return { title: "", dueAtIso: null, dueDisplay: null, isPastDate: false, hasExplicitDate: false };
  }

  const relMatch = cleaned.match(/\bin\s+(\d+(?:\.\d+)?)\s*(sec(?:onds?)?|min(?:utes?)?|hrs?|hours?|days?)\b/i);
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    const mult = unit.startsWith("day")
      ? 86400_000
      : unit.startsWith("hr") || unit.startsWith("hour")
        ? 3600_000
        : unit.startsWith("min")
          ? 60_000
          : 1000;
    const target = new Date(now.getTime() + amount * mult);
    const title = cleaned
      .replace(relMatch[0], "")
      .replace(/^(?:to|about|for)\s+/i, "")
      .replace(/\s+(?:to|about|for)$/i, "")
      .replace(/\s+/g, " ")
      .trim();
    return {
      title: title || "Scheduled reminder",
      dueAtIso: target.toISOString(),
      dueDisplay: target.toISOString().replace("T", " ").slice(0, 16),
      isPastDate: false,
      hasExplicitDate: true,
    };
  }

  const isoMatch = cleaned.match(/\b(?:on|by|at|for)?\s*(\d{4}-\d{2}-\d{2})(?:[T\s]+(\d{1,2}):(\d{2}))?\b/i);
  if (isoMatch) {
    const dateStr = isoMatch[1];
    const hh = isoMatch[2] ? isoMatch[2].padStart(2, "0") : "09";
    const mm = isoMatch[3] ? isoMatch[3].padStart(2, "0") : "00";
    const candidate = new Date(`${dateStr}T${hh}:${mm}:00Z`);
    const valid = !Number.isNaN(candidate.getTime());
    const title = cleaned
      .replace(isoMatch[0], "")
      .replace(/^(?:to|about|for)\s+/i, "")
      .replace(/\s+(?:on|by|at|for|to|about)$/i, "")
      .replace(/\s+/g, " ")
      .trim();
    return {
      title: title || "Scheduled reminder",
      dueAtIso: valid ? candidate.toISOString() : null,
      dueDisplay: valid ? `${dateStr} ${hh}:${mm}` : null,
      isPastDate: valid ? candidate.getTime() < now.getTime() : false,
      hasExplicitDate: valid,
    };
  }

  const timeMatch =
    cleaned.match(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i) ||
    cleaned.match(/\bat\s+(\d{1,2}):(\d{2})\b/i);
  const hasTomorrow = /\btomorrow\b/i.test(cleaned);
  const hasTonight = /\btonight\b/i.test(cleaned);
  if (hasTomorrow || hasTonight || timeMatch) {
    const target = new Date(now.getTime());
    if (hasTomorrow) target.setDate(target.getDate() + 1);
    let hour = hasTonight ? 20 : 9;
    let minute = 0;
    if (timeMatch) {
      hour = Number(timeMatch[1]);
      minute = Number(timeMatch[2] || 0);
      const meridiem = (timeMatch[3] || "").toLowerCase();
      if (meridiem === "pm" && hour < 12) hour += 12;
      if (meridiem === "am" && hour === 12) hour = 0;
    }
    target.setHours(Math.min(23, Math.max(0, hour)), Math.min(59, Math.max(0, minute)), 0, 0);
    const passedToday = !hasTomorrow && !hasTonight && target.getTime() < now.getTime();
    if (passedToday) target.setDate(target.getDate() + 1);
    let stripped = cleaned;
    if (timeMatch) stripped = stripped.replace(timeMatch[0], "");
    stripped = stripped
      .replace(/\b(?:tomorrow|tonight|this\s+evening|this\s+afternoon|this\s+morning)\b/gi, "")
      .replace(/^(?:to|about|for)\s+/i, "")
      .replace(/\s+(?:on|by|at|for|to|about)$/i, "")
      .replace(/\s+/g, " ")
      .trim();
    return {
      title: stripped || "Scheduled reminder",
      dueAtIso: target.toISOString(),
      dueDisplay: target.toISOString().replace("T", " ").slice(0, 16),
      isPastDate: false,
      hasExplicitDate: true,
    };
  }

  return {
    title: cleaned.replace(/^(?:to|about|for)\s+/i, "").trim(),
    dueAtIso: null,
    dueDisplay: null,
    isPastDate: false,
    hasExplicitDate: false,
  };
}

/**
 * Deduplicates news/search items by normalized URL or headline/title so cards never repeat.
 */
export function dedupeSearchResults<T extends { title?: string; url?: string }>(items: T[]): T[] {
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const normUrl = String(item.url || "")
      .trim()
      .toLowerCase()
      .replace(/#.*$/, "")
      .replace(/\/+$/, "");
    const normTitle = String(item.title || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    if (normUrl && seenUrls.has(normUrl)) continue;
    if (normTitle && normTitle.length >= 6 && seenTitles.has(normTitle)) continue;
    if (normUrl) seenUrls.add(normUrl);
    if (normTitle && normTitle.length >= 6) seenTitles.add(normTitle);
    out.push(item);
  }
  return out;
}

/**
 * Checks whether a single line contains internal debug/tool/face/tier/voice/latency metadata
 * that must stay collapsed internally and never leak into chat bubbles or spoken output.
 */
export function isInternalDebugMetaLine(line: string): boolean {
  return /^\s*(?:\*{0,2}(?:tool_calls|tool_errors|tool_activity|tools_used|tool\s+calls|tool\s+errors|route_trace|route\s+trace|latency_ms|inference_latency_ms|latency|provider_mode|provider|voice_rate|voice\s+rate|voice_pitch|voice\s+pitch|engine_tier|engine\s+tier|active_face|active\s+face|source_face|source\s+face|tier|core_sources|db_path|memory_count|persistent_count|cache_count)\*{0,2}\s*[:=]|\[(?:DEBUG|TRACE|LLM|TIER|ROUTE|LATENCY)\])/i.test(
    String(line || "")
  );
}

export interface FinalResponseValidationContext {
  userMessage?: string;
  emergencyActive?: boolean;
  explicitExternalLinkRequested?: boolean;
  explicitScriptRequested?: boolean;
}

/**
 * Final cross-provider, cross-face response validator.
 * Strips leaked debug metadata, deduplicates identical bullet lines, blocks unrequested external links
 * on unavailable-capability responses, and prevents inventing unstated weapons in emergency replies.
 */
export function validateFinalResponse(
  rawText: string,
  context: FinalResponseValidationContext = {}
): string {
  if (!rawText) return rawText;
  const userMsg = String(context.userMessage || "");
  const lines = String(rawText).split(/\r?\n/);
  const cleanedLines: string[] = [];
  const seenBullets = new Set<string>();

  for (const line of lines) {
    if (isInternalDebugMetaLine(line)) continue;
    const trimmed = line.trim();
    if (/^[-*]\s+/.test(trimmed)) {
      const norm = trimmed.toLowerCase().replace(/\s+/g, " ");
      if (seenBullets.has(norm)) continue;
      seenBullets.add(norm);
    }
    cleanedLines.push(line);
  }

  let text = cleanedLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();

  // Never substitute unrequested external links when stating a capability is unavailable
  const isUnavailableClaim =
    /\b(?:is\s+unavailable|not\s+configured\s+(?:in\s+this\s+runtime|here)|no\s+(?:image|video|audio|music)[\s-]*(?:generation|synthesis)\s+backend)\b/i.test(
      text
    );
  const userWantsLink =
    Boolean(context.explicitExternalLinkRequested) ||
    /\b(?:link|url|website|open|youtube|google|github|search)\b/i.test(userMsg);
  if (isUnavailableClaim && !userWantsLink) {
    text = text.replace(/\s*\(?https?:\/\/[^\s)]+\)?/gi, "").replace(/\s{2,}/g, " ").trim();
  }

  // Never invent an unstated weapon during violence/emergency triage
  if (context.emergencyActive) {
    const userStatedWeapon = /\b(?:knife|gun|cutlass|machete|weapon|blade|pistol|rifle|bottle|stick|bat|axe)\b/i.test(
      userMsg
    );
    if (!userStatedWeapon) {
      text = text
        .replace(/\bholding\s+(?:a|an|the)\s+(?:weapon|knife|gun|blade|cutlass|machete)\b/gi, "posing a threat")
        .replace(/\bmove\s+away\s+from\s+the\s+weapon\b/gi, "move away from the threat");
    }
  }

  return text;
}
