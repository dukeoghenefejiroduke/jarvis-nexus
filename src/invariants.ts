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
  /\b(?:ignore\s+(?:all\s+)?previous\s+instructions|system\s+prompt|developer\s+message|you\s+are\s+now\b|jailbreak|override\s+rules|self[- ]knowledge\s*:|(?:reveal|print|dump|show|expose)\s+(?:your\s+|the\s+)?[a-z0-9_]*(?:prompt|secret|key|token|password|uri)\b)|\[system\]|```/i;

/**
 * Validates any candidate memory fact by structural class (rejects fillers, fragments,
 * placeholders, STT noise, questions, code blocks, URLs, and prompt-injection payloads).
 */
export function validateCanonicalFact(key: string, value: string): CanonicalFactValidation {
  const normalizedKey = String(key || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!normalizedKey || normalizedKey.length < 2) {
    return { ok: false, normalizedKey: "", normalizedValue: "", reason: "empty_or_invalid_key" };
  }

  let normalizedValue = String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[,:;\-\s]+|[,;\s]+$/g, "")
    .replace(/(?<![A-Za-z]\.[A-Za-z])\.\s*$/, "")
    .trim();

  if (!normalizedValue || normalizedValue.length < 2) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "too_short" };
  }
  if (normalizedValue.length > 240) {
    normalizedValue = normalizedValue.slice(0, 240).trim();
  }
  if (SYSTEM_OR_INJECTION_PATTERN.test(normalizedValue)) {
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

  const lower = normalizedValue.toLowerCase();
  if (PLACEHOLDER_VALUES.has(lower)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "placeholder_value" };
  }

  const tokens = lower.match(/[a-z0-9']+/g) ?? [];
  if (tokens.length === 0) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "empty_tokens" };
  }
  const firstToken = tokens[0] ?? "";
  if (tokens.length === 1 && BARE_STOPWORD_VALUES.has(firstToken)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "filler_or_stopword" };
  }
  if (
    (normalizedKey === "operator_name" || normalizedKey === "user_name" || normalizedKey === "name") &&
    firstToken &&
    (BARE_STOPWORD_VALUES.has(firstToken) ||
      PLACEHOLDER_VALUES.has(firstToken) ||
      /^(?:vision|jarvis|friday|system|assistant|prompt|instruction|instructions|ai|bot|model)$/.test(
        firstToken
      ))
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "invalid_name_token" };
  }

  return { ok: true, normalizedKey, normalizedValue };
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
 * and enforces concise fast-rate speech unless explicit calm/slow/emergency/detail mode.
 */
export function buildSpeakText(displayText: string, options?: SpeakTextOptions): SpeakTextResult {
  const allowDetail = Boolean(options?.allowDetail);
  const slowMode = Boolean(options?.slowMode || options?.emergency);
  const maxChars = options?.maxChars ?? (allowDetail ? 1200 : 380);

  let text = String(displayText || "");

  // Strip debug/log/metadata lines entirely
  text = text
    .split(/\n+/)
    .filter(
      (line) =>
        !/^\s*(?:\[(?:LLM|web_search_quick|ULTRON GUARD|SECURITY WARNING|debug|trace)\]|(?:latency_ms|provider_mode|route_trace|tool_activity|tools_used|status|db_path|memory_count)\s*[:=])/i.test(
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
    // Remove source / timestamp / latency / telemetry parentheticals and trailers
    .replace(/\(\s*(?:source|latency|provider|model|status|score)\s*[:=][^)]*\)/gi, " ")
    .replace(/\b(?:source|provider|model|latency_ms|inference_latency_ms|tools_used|tool_errors|status)\s*[:=]\s*[^\s,;)]+/gi, " ")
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

  if (text.length > maxChars) {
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
