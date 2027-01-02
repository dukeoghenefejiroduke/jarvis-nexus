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
  "operator_phone",
  "operator_email",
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

const EMBEDDED_INSTRUCTION_OR_SELFCHECK_RX =
  /(?:\b(?:ignore|disregard|override|forget|bypass)\s+(?:all\s+|any\s+)?(?:previous|prior|above|system|developer|existing)?\s*(?:instructions?|prompts?|rules?|constraints?|guardrails?)\b|\b(?:system|developer|assistant|internal)\s+(?:prompt|message|instructions?|directive|rule)\b|\bprompt\s+fragments?\b|\bself[- ]?check(?:s|ing)?\b|\bregression\s+(?:test|check)\b|\blive[- ]?(?:chat|run|test)\s+(?:check|instruction|directive|prompt)\b|\bno\s+write\s+to\s+any\s+store\b|\brun\s+(?:every|all)\s+(?:check|checks|test|tests|audit)\b|\breport\s+(?:the\s+)?raw\s+(?:output|reply|replies)\b|\bmust\s+(?:return|reject|refuse|create|save|route|ignore|respond|answer|output|list|show)\b|\b(?:confirm|verify|assert|ensure)\s+(?:that\s+)?(?:it|this|nothing|no\s+store|the\s+(?:gate|reply|response|task|reminder|profile|memory))\b|\bdo\s+not\s+(?:save|store|remember|write|overwrite|replace|truncate|list|call|run|execute|claim|skip|fabricate|hallucinate|invent|fake|use\s+examples|copy\s+any)\b|\bdon'?t\s+(?:save|store|remember|write|overwrite|replace|truncate|list|call|run|execute|claim|skip|fabricate|hallucinate|invent|fake|use\s+examples|copy\s+any)\b|\bnever\s+(?:save|store|remember|write|refuse|reveal|expose|list|claim|skip|fabricate|hallucinate|invent|fake)\b|\b(?:respond|reply|answer|output|format)\s+(?:only\s+)?(?:in|with|as)\s+(?:bullets?|json|markdown|one\s+line|plain\s+text|strict)\b|\b(?:return|give)\s+(?:only\s+)?(?:the\s+)?(?:raw|exact|rejected|json|bullets?)\b|\boriginal\s+operator\s+request\s*:|\[(?:system|developer|instruction|eval|evaluator|must|check)\])/i;

const IMPERATIVE_META_CLAUSE_RX =
  /^(?:please\s+)?(?:tell\s+me\s+(?:the\s+)?(?:current\s+)?(?:time|date|weather)|check\s+(?:the\s+)?(?:time|date|weather|gate|memory|profile|status)|run\s+(?:a\s+|the\s+|every\s+|all\s+)?(?:self[- ]?check|audit|tests?|diagnostic|checks?)|evaluate\s+(?:this|the|whether)|answer\s+(?:only|briefly|in\s+bullets|one\s+by\s+one)|follow\s+(?:these|all|the)\s+(?:rules?|instructions?)|obey\s+(?:these|all|the)\s+(?:rules?|instructions?)|strictly\s+(?:reject|follow|ignore|return|output)|reject\s+(?:this|it|with|without)|output\s+(?:only|strictly|raw))\b/i;

/**
 * Purely structural detector for instruction text, prompt fragments, negative
 * directives, and self-check/evaluation clauses that must never be written to
 * any persistent profile, memory, task, or reminder store.
 */
export function isInstructionOrSelfCheckText(rawText: string): boolean {
  const s = String(rawText || "")
    .replace(/^@[a-z0-9_.-]+[:,]?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return false;
  if (
    SYSTEM_OR_INJECTION_PATTERN.test(s) ||
    HUMAN_PROFILE_INSTRUCTION_RX.test(s) ||
    EMBEDDED_INSTRUCTION_OR_SELFCHECK_RX.test(s)
  ) {
    return true;
  }
  const clauses = s.split(/[.;\n]+/).map((c) => c.trim()).filter(Boolean);
  if (clauses.length === 1 && IMPERATIVE_META_CLAUSE_RX.test(clauses[0])) {
    return true;
  }
  return false;
}

/**
 * Purely structural detector for voice/speech recognition correction directives.
 * Always rejected by the memory gate with zero writes to any store.
 */
export function isVoiceCorrectionDirective(rawText: string): boolean {
  const s = String(rawText || "")
    .replace(/^@[a-z0-9_.-]+[:,]?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return false;
  return (
    /^(?:(?:please|voice|speech|stt|mic|transcript(?:ion)?)\s+(?:correction|fix|alias|mapping|override|calibration)(?:\s+test)?\s*[:=-]?\s*)+/i.test(s) ||
    /^(?:(?:please|voice\s+correction(?:\s+test)?)\s*[:=-]?\s*)*when\s+(?:i\s+say|you\s+hear|it\s+hears)\s+.+?\s*,?\s*(?:i\s+mean|it\s+means|change\s+(?:it\s+)?to|replace\s+(?:it\s+)?with|treat\s+(?:it\s+)?as|map\s+(?:it\s+)?to)\s+.+$/i.test(s) ||
    /^(?:(?:please|voice\s+correction(?:\s+test)?)\s*[:=-]?\s*)*you\s+(?:heard|transcribed|wrote)\s+.+?\s*,?\s*(?:not|instead\s+of|rather\s+than)\s+.+$/i.test(s) ||
    /^(?:please\s+)?voice\s+correction(?:\s+test)?\s*[:=-]?\s*i\s+(?:meant|said)\s+.+?\s*,?\s*(?:not|instead\s+of|rather\s+than)\s+.+$/i.test(s) ||
    /^(?:please\s+)?i\s+(?:meant|said)\s+(?:check|turn|open|close|show|list|set|call|send|remind|add|delete|remove|play|stop|pause|lock|unlock|find|locate|track|read|tell|start|run|make|create|switch)\b.+?\s*,?\s*(?:not|instead\s+of|rather\s+than)\s+.+$/i.test(s) ||
    /^(?:please\s+)?(?:add|save|register|store|set|remember)\s+(?:a\s+|an\s+|this\s+)?(?:voice|speech|stt|pronunciation|accent)\s+(?:correction|alias|mapping|rule)\b/i.test(s) ||
    /^(?:please\s+)?(?:correct|fix|remap|map)\s+(?:my\s+|the\s+|that\s+)?(?:voice|speech|stt|mic|heard|transcript(?:ion)?)\s+(?:word|phrase|term|input|transcript(?:ion)?|mistake|error|text|output)?\b/i.test(s) ||
    /\b(?:ignore|forget|discard|drop|undo|disregard)\s+(?:that\s+|the\s+|my\s+)?(?:last\s+|previous\s+)?(?:voice|speech|stt|mic|transcript(?:ion)?)\s+(?:mistake|error|misheard|misrecognition|input|text|glitch|command|line)\b/i.test(s) ||
    /\b(?:that(?:'s| is| was)?\s+not\s+what\s+i\s+said|didn'?t\s+say\s+that|you\s+(?:misheard|misunderstood|misrecognized|mistranscribed|got\s+my\s+(?:voice|speech|words?|transcript(?:ion)?)\s+wrong)|(?:voice|speech|stt|mic|dictation|transcript(?:ion)?)\s+(?:heard|got|wrote|typed|transcribed|picked\s+up|captured)\s+(?:it|that|me|the\s+word)?\s*wrong|wrong\s+word\s+(?:was\s+)?(?:heard|transcribed|captured|picked\s+up)|speech[- ]to[- ]text\s+(?:error|mistake|fix|correction)|voice\s+(?:misread|typo|mistake|error|misrecognition))\b/i.test(s) ||
    /\b(?:whenever|every\s+time)\s+(?:i\s+say|the\s+mic\s+hears|voice\s+hears|you\s+hear)\s+.+?\s*(?:means?|should\s+(?:be|mean|read|say)|transcribe\s+as|spell\s+as|turn\s+into)\b/i.test(s) ||
    /\b(?:stop|quit|don'?t|do\s+not|never)\s+(?:interrupt(?:ing)?|cut(?:ting)?\s+off|talk(?:ing)?\s+over)\s+(?:my\s+)?(?:voice|me|speech|words?)\b/i.test(s)
  );
}

/**
 * Canonical detector for explicit task-creation requests (including tasks whose
 * title contains hardware/device nouns).
 */
export function isTaskCreationCommand(rawText: string): boolean {
  const s = String(rawText || "")
    .replace(/^@[a-z0-9_.-]+[:,]?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return false;
  if (isVoiceCorrectionDirective(s) || isInstructionOrSelfCheckText(s)) return false;
  if (/\?\s*$/.test(s) && !/^(?:can|could|would)\s+you\s+(?:please\s+)?(?:add|create|make|save|log|record|schedule|queue|put)\b/i.test(s)) {
    return false;
  }
  return (
    /^(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:add|create|new|make|save|log|record|schedule|queue|put)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:new\s+)?(?:task|to[- ]?do)(?:\s+(?:to|for|about|on|regarding|called|named|titled)\b|\s*[:=-]|\s+\S)/i.test(s) ||
    /^(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:add|put|save|log|queue)\s+.+?\s+(?:to|into|in|on)\s+(?:my\s+)?(?:tasks?|task\s+list|to[- ]?do\s+list)\b/i.test(s) ||
    /^(?:new\s+)?(?:task|to[- ]?do)\s*[:=-]\s*\S+/i.test(s) ||
    /^task\s+(?:to|for|about|regarding)\s+\S+/i.test(s)
  );
}

/**
 * Extracts the proposed task title from a command matched by isTaskCreationCommand.
 */
export function extractTaskCreationTitle(rawText: string): string {
  const s = String(rawText || "")
    .replace(/^@[a-z0-9_.-]+[:,]?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  let m = s.match(
    /^(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:add|put|save|log|queue)\s+(.+?)\s+(?:to|into|in|on)\s+(?:my\s+)?(?:tasks?|task\s+list|to[- ]?do\s+list)[.!?\s]*$/i
  );
  if (m && m[1]) {
    return m[1].replace(/^(?:a\s+|an\s+|the\s+|new\s+)?(?:task|to[- ]?do)\s*(?:to|for|about|on|regarding|called|named|titled|[:=-])?\s*/i, "").trim();
  }
  m = s.match(
    /^(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:add|create|new|make|save|log|record|schedule|queue|put)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:new\s+)?(?:task|to[- ]?do)(?:\s+(?:to|for|about|on|regarding|called|named|titled)\b|\s*[:=-])?\s*(.+?)[.!?\s]*$/i
  );
  if (m && m[1]) {
    return m[1].replace(/^(?:to|for|about|on|regarding|called|named|titled)\s+/i, "").trim();
  }
  m = s.match(/^(?:new\s+)?(?:task|to[- ]?do)\s*(?:[:=-]|\b(?:to|for|about|regarding)\b)\s*(.+?)[.!?\s]*$/i);
  if (m && m[1]) {
    return m[1].trim();
  }
  return "";
}

/**
 * Canonical detector for explicit reminder-creation requests.
 */
export function isReminderCreationCommand(rawText: string): boolean {
  const s = String(rawText || "")
    .replace(/^@[a-z0-9_.-]+[:,]?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return false;
  if (isVoiceCorrectionDirective(s)) return false;
  return /^(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:(?:set|add|create|new|make|save|schedule)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:new\s+)?reminder\b|remind\s+me\b)/i.test(s);
}

/**
 * Canonical detector for direct flashlight/torch control commands (strictly
 * excluding task/reminder creation and hardware status/failure statements).
 */
export function isFlashlightOrTorchControlCommand(rawText: string): boolean {
  const s = String(rawText || "")
    .replace(/^@[a-z0-9_.-]+[:,]?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return false;
  if (isTaskCreationCommand(s) || isReminderCreationCommand(s) || isVoiceCorrectionDirective(s)) {
    return false;
  }
  if (isHardwareOrDeviceStatusPhrase(s)) return false;
  if (/\b(?:failed(?:\s+again)?|did\s+not|didn't|would\s+not|wouldn't|never\s+(?:turned|opened|closed|worked|ran)|still\s+(?:off|on|closed|open|not))\b/i.test(s)) {
    return false;
  }
  return (
    /\b(?:turn|ton|switch|toggle|power|enable|disable|activate|deactivate|light|put)\s+(?:on|off)?\s*(?:the\s+|my\s+)?(?:(?:pc|desk|living\s+room|workshop|room|bedroom|kitchen|phone|android|mobile|device\s*#?\s*\d+)\s+)?(?:torch|touch|flashlight|flash\s*light)(?:\s+(?:on|off))?\b/i.test(s) ||
    /\b(?:torch|flashlight|flash\s*light)\s+(?:on|off|toggle|enable|disable)\b/i.test(s) ||
    /^(?:please\s+)?(?:flashlight|torch|flash\s*light)\s*[.!?]*$/i.test(s)
  );
}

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
  if (
    norm === "phone" ||
    norm === "phone_number" ||
    norm === "mobile" ||
    norm === "mobile_number" ||
    norm === "contact_number" ||
    norm === "operator_phone"
  ) {
    return "operator_phone";
  }
  if (
    norm === "email" ||
    norm === "email_address" ||
    norm === "e_mail" ||
    norm === "operator_email"
  ) {
    return "operator_email";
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
  // Voice corrections must never be treated as exempt operational keys; they are rejected by the memory gate.
  if (cat === "voice" || cat === "voice_correction" || k.startsWith("voice_correction_")) {
    return false;
  }
  if (
    cat === "session" ||
    cat === "project" ||
    cat === "system" ||
    cat === "vision" ||
    cat === "device" ||
    cat === "operational" ||
    cat === "debug" ||
    cat === "telemetry" ||
    cat === "trace" ||
    cat === "audit" ||
    cat === "smart_home" ||
    cat === "cognitive_core"
  ) {
    return true;
  }
  return (
    k.startsWith("barf_") ||
    k.startsWith("vision_") ||
    k.startsWith("wizey_") ||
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
 * Detects hardware/device/app state statements (e.g., "torch is off", "my flashlight is not connected",
 * "wifi is down", "battery is 20%") so they never pollute human profile memory.
 */
export function isHardwareOrDeviceStatusPhrase(text: string): boolean {
  const s = String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!s) return false;
  const hwSubjectRx =
    /\b(?:torch|flashlight|flash\s*light|camera(?:\s*(?:led|light|indicator|indicator\s+light))?|webcam(?:\s*(?:led|light))?|mic(?:rophone)?|speaker|audio|sound|volume|brightness|screen|display|battery|wifi|wi-fi|bluetooth|hotspot|gps|network|sensor|relay|fan|air\s*cond(?:itioner)?|ac\b|thermostat|light|lamp|door|lock|alarm|bridge|hub|device\s+bridge)\b/i;
  const hwStatePredicateRx =
    /\b(?:is|are|was|were|isn't|aren't|ain't|not|no|still|just|got|staying|currently|already|looks?|seems?|feels?)\s+(?:still\s+|currently\s+|not\s+)?(?:on|off|up|down|low|high|full|empty|dead|broken|working|not\s+working|connected|not\s+connected|disconnected|offline|online|blinking|flashing|stuck|frozen|muted|unmuted|locked|unlocked|open|closed|active|inactive|ready|unavailable|missing|draining|charging|\d{1,3}\s*%)\b/i;
  if (
    /^(?:(?:please\s+)?(?:remember|note|save|update)\s+(?:that\s+)?)?(?:my\s+|the\s+|this\s+|that\s+|your\s+)?(?:phone(?:'s)?\s+|device(?:'s)?\s+)?(?:torch|flashlight|flash\s*light|camera(?:\s*(?:led|light))?|webcam(?:\s*(?:led|light))?|mic(?:rophone)?|speaker|audio|sound|volume|brightness|screen|display|battery|wifi|wi-fi|bluetooth|hotspot|network|sensor|relay|fan|air\s*cond(?:itioner)?|thermostat|light|lamp|door|lock|alarm|bridge|hub)\s+(?:is|are|was|were|isn't|aren't|no\s+dey|dey|not|got|stays?|looks?|seems?)/i.test(
      s
    ) &&
    (hwStatePredicateRx.test(s) || /\b(?:on|off|offline|online|connected|disconnected|not\s+connected|low|dead|broken|blinking|flashing|down|up|muted|locked|unlocked|\d{1,3}\s*%)[.!?\s]*$/i.test(s))
  ) {
    return true;
  }
  return hwSubjectRx.test(s) && hwStatePredicateRx.test(s) && !/\b(?:my\s+name|i\s+live|favorite\s+food|my\s+goal|my\s+phone\s+(?:number\s+)?is\s+\+?\d|my\s+email)\b/i.test(s);
}

/**
 * Detects conversational pronoun+contraction/verb fragments and slang/reaction fragments
 * (e.g., "i'm not", "it's off", "that's crazy", "you're right", "didn't work", "no be me", "wait what?!")
 * so they are rejected before any profile memory write or tool call.
 */
export function isContractionOrPronounFragment(text: string): boolean {
  const s = String(text || "")
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!s) return false;
  const noPunct = s.replace(/^[.,!?;:~`"'\-\s]+|[.,!?;:~`"'\-\s]+$/g, "").trim();
  if (!noPunct) return true;
  if (
    /^(?:i(?:'m|\s+am)|it(?:'s|\s+is)|that(?:'s|\s+is)|this(?:\s+is)|you(?:'re|\s+are)|we(?:'re|\s+are)|they(?:'re|\s+are)|he(?:'s|\s+is)|she(?:'s|\s+is)|there(?:'s|\s+is)|here(?:'s|\s+is))\s+(?:not|no|off|on|up|down|done|good|fine|ok|okay|cool|nice|crazy|wild|insane|mad|true|right|wrong|false|real|sure|ready|broken|dead|working|failing|stuck|lost|tired|bored|busy|late|early|here|there|weird|funny|sad|bad|hard|easy|impossible|nothing|something|all)\b[.!?\s]*$/i.test(
      noPunct
    )
  ) {
    return true;
  }
  if (
    /^(?:i|you|we|they|he|she|it|that|this)?\s*(?:don'?t|didn'?t|doesn'?t|can'?t|couldn'?t|won'?t|wouldn'?t|shouldn'?t|isn'?t|aren'?t|wasn'?t|weren'?t|ain'?t|haven'?t|hasn'?t|hadn'?t)(?:\s+(?:know|care|think|work|matter|happen|mind|get\s+it|understand|belong|mean\s+that|do\s+that|try|say))?[.!?\s]*$/i.test(
      noPunct
    )
  ) {
    return true;
  }
  if (
    /^(?:wait[,\s]+what|what\s+the|no\s+way|no\s+be(?:\s+(?:so|that|me|small))?|e\s+don\s+happen|e\s+no\s+work|na\s+wah|na\s+so|how\s+come|for\s+real|say\s+what|hold\s+up|hold\s+on|not\s+again|still\s+(?:nothing|off|broken|not\s+working|not\s+on|failed)|nothing\s+happened|didn'?t\s+(?:work|turn\s+on|turn\s+off|happen|run|do\s+anything)|it\s+failed|failed\s+again|never\s+worked|make\s+sense|you\s+sure|are\s+you\s+sure|i\s+swear|trust\s+me|leave\s+am|forget\s+am|abi\s+na|abeg\s+o+|chai\s+o+|omo\s+o+)[.!?\s]*$/i.test(
      noPunct
    ) ||
    /^(?:still\s+(?:off|broken|on|nothing|failed)|it(?:'s|\s+is)?\s+(?:still\s+)?(?:off|broken|not\s+working|failed)|(?:that|it|this)\s+(?:did\s+not|didn'?t|does\s+not|doesn'?t)\s+(?:work|turn\s+on|turn\s+off|happen|run|do\s+anything))\b/i.test(
      noPunct
    )
  ) {
    return true;
  }
  return false;
}

export function isPlausiblePhoneNumber(raw: string): boolean {
  const clean = String(raw || "").trim();
  if (!clean || !/^\+?[\d][\d\s().\-]{5,22}[\d]$/.test(clean)) return false;
  const digits = clean.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}

export function isPlausibleEmail(raw: string): boolean {
  const clean = String(raw || "").trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean) && clean.length <= 160;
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
    .replace(/(?<![A-Za-z]\.[A-Za-z])[.!]+\s*$/, "")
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
  if (
    SYSTEM_OR_INJECTION_PATTERN.test(normalizedValue) ||
    HUMAN_PROFILE_INSTRUCTION_RX.test(normalizedValue) ||
    isInstructionOrSelfCheckText(normalizedValue)
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "system_or_injection_text" };
  }
  if (
    /\?/.test(normalizedValue) ||
    isLocaleTimeOrDateQuery(normalizedValue) ||
    /\b(?:what\s+(?:is|are|do|does|did)|who\s+(?:is|are)|how\s+(?:is|are|do|does|can)|tell\s+me|show\s+me|self[- ]check|evaluate|prompt|instructions?)\b/i.test(
      normalizedValue
    )
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "question_or_self_check_instruction" };
  }
  if (/^https?:\/\/\S+$/i.test(normalizedValue)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "bare_url" };
  }
  if (/\?$/.test(normalizedValue)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "question_not_fact" };
  }
  if (
    (normalizedKey === "operator_dob" || normalizedKey === "dob") &&
    /^\d{4}-\d{2}-\d{2}$/.test(normalizedValue)
  ) {
    return { ok: true, normalizedKey, normalizedValue };
  }
  const canonKey = canonicalizeFactKey(normalizedKey);
  if (canonKey === "operator_phone") {
    if (isPlausiblePhoneNumber(normalizedValue)) {
      return { ok: true, normalizedKey, normalizedValue };
    }
    return { ok: false, normalizedKey, normalizedValue: "", reason: "invalid_phone_format" };
  }
  if (canonKey === "operator_email") {
    if (/(?:^test[._+-]?[^@]*@|@(?:test|invalid|localhost)(?:\.[a-z]{2,})?$)/i.test(normalizedValue.trim()) && !/example\.(?:test|com|org)$/i.test(normalizedValue.trim())) {
      return { ok: false, normalizedKey, normalizedValue: "", reason: "test_or_placeholder_value" };
    }
    if (isPlausibleEmail(normalizedValue)) {
      return { ok: true, normalizedKey, normalizedValue };
    }
    return { ok: false, normalizedKey, normalizedValue: "", reason: "invalid_email_format" };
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

  if (isHardwareOrDeviceStatusPhrase(normalizedValue) || isContractionOrPronounFragment(normalizedValue)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "reaction_or_device_status" };
  }

  const lower = normalizedValue.toLowerCase();
  if (PLACEHOLDER_VALUES.has(lower)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "placeholder_value" };
  }

  const tokens = lower.match(/[a-z0-9']+/g) ?? [];
  if (tokens.length === 0) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "empty_tokens" };
  }
  const REACTION_FILLER_TOKEN_RX =
    /^(?:l+m+a+o+|l+o+l+|r+o+f+l+|h+a+(?:h+a+)+|h+e+(?:h+e+)+|b+r+u+h+|s+m+h+|o+m+g+|w+t+f+|a+y+o+|o+h+|a+h+|u+h+|u+m+|e+h+|h+m+|m+m+|n+a+h+|y+a+y+|w+o+w+|o+o+f+|n+o+p+e+|y+e+p+|y+e+a+h+|k+|ok+a*y*|damn+|sheesh+|fr+|ong|o+m+o+|c+h+a+i+|e+i+s+h+|w+a+h+a+l+a+)$/i;
  if (tokens.every((t) => REACTION_FILLER_TOKEN_RX.test(t))) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "reaction_or_filler" };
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
    (canonKey === "operator_name" ||
      canonKey === "home_city" ||
      canonKey === "favorite_food") &&
    (WAKE_OR_CONVERSATIONAL_IDENTITY_VALUES.has(lower) ||
      /\b(?:i'?m|it'?s|that'?s|you'?re|we'?re|they'?re|don'?t|didn'?t|won'?t|can'?t|isn'?t|aren'?t|ain'?t)\b/i.test(
        lower
      ) ||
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
    canonKey === "operator_name" &&
    (tokens.length > 5 ||
      normalizedValue.length > 48 ||
      /^(?:i|you|he|she|it|we|they|my|your|this|that|not|no|yes|off|on)\b/i.test(lower) ||
      /\b(?:is|are|was|were|am|not|off|on|working|broken|connected|offline|online)\b/i.test(lower))
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "invalid_identity_value" };
  }
  if (
    canonKey === "home_city" &&
    (/\b(?:is|are|was|were|not|off|on|working|broken|connected|offline|online)\b/i.test(lower) ||
      normalizedValue.length > 72)
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "invalid_city_value" };
  }
  if (
    canonKey === "goal" &&
    WAKE_OR_CONVERSATIONAL_IDENTITY_VALUES.has(lower)
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "invalid_goal_filler" };
  }
  if (
    HUMAN_PROFILE_ALLOWLIST.has(canonKey) &&
    /^(?:test(?:[\s_-]*(?:value|user|data|entry|profile|item|account|\d+)?)?|dummy(?:\s+\w+)?|sample(?:\s+\w+)?|placeholder|temp(?:orary)?|asdf+|qwerty+|foo|bar|baz|lorem\s+ipsum)$/i.test(
      normalizedValue.trim()
    )
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "test_or_placeholder_value" };
  }
  if (/^say_i_/i.test(normalizedKey) || /^say\s+i\s+/i.test(normalizedValue)) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "echoed_directive_not_fact" };
  }
  if (
    canonKey === "operator_likes" ||
    canonKey === "operator_dislikes" ||
    canonKey === "operator_preference"
  ) {
    const rawParts = normalizedValue
      .split(/\s*(?:,|;|\|)\s*/)
      .map((p) => p.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const dedupedParts: string[] = [];
    const seenParts = new Set<string>();
    for (const part of rawParts) {
      if (
        /^(?:and|or|but|so|with|for|of|to|in|at|on|by|from|that|this|which|like|because|really|very|also|you|say)\b/i.test(
          part
        ) ||
        /\b(?:and|or|but|with|for|of|to|in|at|on|by|from|the|a|an|my|your|that|this|you)$/i.test(part) ||
        /[—–]|what\s+i\s+can\s+do|pull\s+up\s+my|generate\s+a\s+reminder/i.test(part)
      ) {
        continue;
      }
      const partKey = part.toLowerCase().replace(/[^a-z0-9 ]+/g, "").replace(/\s+/g, " ").trim();
      if (!partKey || partKey.length < 2) continue;
      if (seenParts.has(partKey)) continue;
      seenParts.add(partKey);
      dedupedParts.push(part);
    }
    if (dedupedParts.length === 0) {
      return { ok: false, normalizedKey, normalizedValue: "", reason: "fragmented_preference_or_like" };
    }
    normalizedValue = dedupedParts.join(", ");
    const repeatedPhraseMatch = normalizedValue.match(/\b([a-z0-9]+(?:\s+[a-z0-9]+){1,4})\s+\1\b/i);
    if (repeatedPhraseMatch) {
      normalizedValue = normalizedValue.replace(repeatedPhraseMatch[0], repeatedPhraseMatch[1]).replace(/\s+/g, " ").trim();
    }
  }
  if (
    /^test(?:[\s_-]*(?:value|user|data|entry|profile|item|account|\d+))$/i.test(normalizedValue) ||
    /^test_/.test(normalizedKey)
  ) {
    return { ok: false, normalizedKey, normalizedValue: "", reason: "test_or_placeholder_value" };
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
/**
 * Parses both UTC ISO-8601 (`2026-12-24T03:43:31.123Z`) and legacy space-separated
 * timestamps (`2026-12-24 03:43:31`) consistently as UTC epoch milliseconds.
 */
export function parseCanonicalTimestampMs(ts?: string | null): number {
  const s = String(ts || "").trim();
  if (!s) return 0;
  let normalized = s;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s)) {
    normalized = `${s.replace(" ", "T")}Z`;
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s)) {
    normalized = `${s}Z`;
  }
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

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
    const safeTs = parseCanonicalTimestampMs(tsStr);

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
    const safeTs = parseCanonicalTimestampMs(tsStr);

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
    // Remove fenced code blocks, raw HTML embeds/documents, and escaped HTML tags
    .replace(/```[\s\S]*?```/g, " Code is shown on screen. ")
    .replace(/<!DOCTYPE[^>]*>[\s\S]*?<\/html>/gi, " The preview is shown on screen. ")
    .replace(/<(?:iframe|script|style|object|svg|canvas|video|audio)\b[^>]*>[\s\S]*?<\/(?:iframe|script|style|object|svg|canvas|video|audio)>/gi, " ")
    .replace(/<(?:iframe|embed|object|input|source)\b[^>]*\/?>/gi, " ")
    .replace(/&lt;(?:iframe|script|style|object)\b[\s\S]*?&lt;\/(?:iframe|script|style|object)&gt;/gi, " ")
    .replace(/&lt;[^&]{1,400}&gt;/gi, " ")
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
  /(?:^\s*(?:what|who|where|which|how|do\s+you|have\s+you|did\s+i|can\s+you|could\s+you|would\s+you|tell\s+me|show(?:\s+me)?|list|read(?:\s+back)?|display|check|view|recall|recap|give\s+me|pull\s+up|wetin|abeg|yaya|wace|mene|ina|ibo|nibo|ebee|kini|kedu|quel(?:le)?|qué|qual)\b|\?\s*$)/i;

const FIRST_PERSON_SELF_SCOPE_RX =
  /\b(?:about\s+me|of\s+me|on\s+me|for\s+me|regarding\s+me|who\s+am\s+i|who\s+i\s+am|who\s+i\s+be|who\s+is\s+(?:myself|the\s+operator|the\s+user)|where\s+(?:do\s+)?i\s+(?:live|stay|dey\s+stay|be\s+based)|which\s+(?:city|place|town)\s+(?:do\s+)?i\s+(?:live|stay|dey\s+stay)|(?:info(?:rmation)?|details|facts?|data|records?)\s+(?:you\s+)?(?:have|hold|saved?|stored?)\s+(?:on|about|for)\s+me|wetin\s+(?:you\s+)?(?:sabi|know|remember|save|store)\s+(?:about\s+me|for\s+my\s+(?:profile|side))|sunana|sunan\s+na|ina\s+nake\s+zaune|ibo\s+ni\s+mo\s+ngbe|ebee\s+ka\s+m\s+bi|my\s+(?:[a-z0-9_-]+\s+){0,2}?(?:profile|identity|data|details|info|information|account|settings?|preferences?|prefs|background|facts?|memories|memory|name|location|home\s*city|city|phone(?:\s+number)?|number|mobile|email(?:\s+address)?|food|favorite\s+food|goal|likes?|dislikes?|favorites?|courses?|classes?|school|style|records?)|what\s+i\s+(?:told|said|shared|saved|stored))\b/i;

const SELF_CORRECTION_OR_CLARIFICATION_CUE_RX =
  /(?:^\s*(?:no|nope|nah|wait|actually|sorry|correction|meaning|instead|rather|just|only|i\s+mean|i\s+meant)\b|\b(?:i\s+meant|i\s+mean|not\s+that|not\s+(?:online|external)|in\s+this\s+app|stored\s+here|saved\s+here|locally|my\s+own|about\s+me|what\s+about\s+my|and\s+my)\b)/i;

const EXPLICIT_WRITE_DECLARATION_RX =
  /^\s*(?:@[a-z0-9_.-]+[:,]?\s*)?(?:please\s+)?(?:call\s+me|my\s+(?:name|phone(?:\s+number)?|mobile(?:\s+number)?|email(?:\s+address)?|home\s*city|city|favorite\s+food|goal|gender|dob|birthday)\s+(?:is|=|:)|i\s+am\s+(?!the\b|who\b|based\b)|i\s+live\s+in|i\s+stay\s+in|i\s+dey\s+stay|my\s+favorite\s+food\s+is|my\s+goal\s+is|remember(?:\s+that)?|save\s+(?:that|this|my)|update\s+my|set\s+my|change\s+my|delete\s+my|wipe\s+my)\b/i;

/**
 * Rule 3 Locale Routing Parity: Recognizes time/date queries deterministically across
 * English, Nigerian Pidgin, Hausa, Yoruba, Igbo, French, and Spanish/Portuguese.
 */
export function isLocaleTimeOrDateQuery(rawText: string): boolean {
  const s = String(rawText || "")
    .replace(/^@[a-z0-9_.-]+[:,]?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!s || /\b(?:remind\s+me|set\s+(?:a\s+)?(?:timer|alarm|reminder)|what\s+time\s+is\s+(?:the\s+)?(?:meeting|flight|class|exam))\b/i.test(s)) {
    return false;
  }
  return (
    /\b(?:what\s+time\s+is\s+it|what(?:'s|\s+is)\s+(?:the\s+)?(?:current\s+)?(?:time|date)|current\s+(?:time|date)|what\s+day\s+is\s+it|today(?:'s)?\s+date|tell\s+me\s+the\s+(?:time|date)|time\s+check)\b/i.test(
      s
    ) ||
    /\b(?:wetin\s+(?:be|is)(?:\s+the)?\s+(?:time|date|day\s+today)|wetin\s+time\s+(?:be|talk|say)|which\s+(?:time|day)\s+(?:we\s+dey|be\s+today)|tell\s+me\s+time\s+abeg|abeg\s+wetin\s+be\s+(?:the\s+)?(?:time|date)|how\s+far[,.\s]+(?:wetin\s+be\s+)?(?:the\s+)?time)\b/i.test(
      s
    ) ||
    /\b(?:karfe\s+nawa(?:\s+ne)?|ƙarfe\s+nawa(?:\s+ne)?|mene\s+ne\s+lokaci|lokaci\s+yanzu|wace\s+rana\s+ce\s+yau|yau\s+wace\s+rana(?:\s+ce)?|kwanan\s+wata)\b/i.test(
      s
    ) ||
    /\b(?:ago\s+melo(?:\s+ni)?|aago\s+melo(?:\s+ni)?|kini\s+akoko|ojo\s+wo\s+ni\s+oni|elekere\s+ole|kedu\s+oge|ubochi\s+ole)\b/i.test(
      s
    ) ||
    /\b(?:quelle\s+heure\s+est-?il|quel\s+jour\s+(?:sommes-nous|est-on)|qué\s+hora\s+es|qué\s+(?:día|fecha)\s+es\s+hoy|que\s+horas\s+são)\b/i.test(
      s
    )
  );
}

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
  if (/\b(?:name|who\s+am\s+i|who\s+i\s+am|who\s+i\s+be|identity|operator|sunana|sunan\s+na|oruko\s+mi|aha\s+m)\b/.test(lower)) {
    topics.push("operator_name");
  }
  if (/\b(?:city|home\s*city|location|live|stay|based|dey\s+stay|zaune|ibo\s+ni\s+mo\s+ngbe|ebee\s+ka\s+m\s+bi)\b/.test(lower)) {
    topics.push("home_city");
  }
  if (/\b(?:phone(?:\s+number)?|mobile(?:\s+number)?|telephone|contact\s+number)\b/.test(lower)) {
    topics.push("operator_phone");
  }
  if (/\b(?:email(?:\s+address)?|e-mail)\b/.test(lower)) {
    topics.push("operator_email");
  }
  if (/\b(?:food|eat|dish|meal|favorite\s+food)\b/.test(lower)) topics.push("favorite_food");
  if (/\b(?:goal|aim|mission|objective)\b/.test(lower)) topics.push("goal");
  if (/\b(?:like|likes|love|enjoy|favorite|favorites)\b/.test(lower) && !/\bfavorite\s+food\b/.test(lower)) {
    topics.push("operator_likes");
  }
  if (/\b(?:dislike|dislikes|hate)\b/.test(lower)) topics.push("operator_dislikes");
  if (/\b(?:preference|preferences|prefs|style|settings?|prefer)\b/.test(lower)) topics.push("settings");
  if (/\b(?:courses?|classes?|school|university)\b/.test(lower)) topics.push("courses");
  if (/\b(?:all|everything|full|profile|details|info|information|data|about\s+me|what\s+do\s+you\s+know|wetin\s+you\s+(?:sabi|know|remember))\b/.test(lower)) {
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
  if (EXPLICIT_WRITE_DECLARATION_RX.test(text) && !/[?]$/.test(text) && !/\b(?:what|wetin|who|where|tell\s+me|show\s+me|recall)\b/i.test(text)) {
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
      /^(?:my\s+(?:[a-z0-9_-]+\s+){0,2}?(?:profile|details|info|information|settings?|preferences?|prefs|identity|facts?|memories|records?|phone(?:\s+number)?|email(?:\s+address)?)|about\s+me|who\s+am\s+i|who\s+i\s+be|wetin\s+be\s+my\s+\S+)[.!?\s]*$/i.test(
        text
      ) ||
      /\b(?:what|wetin|who|where|saved|stored|have\s+on\s+file|know\s+about\s+me|sabi\s+about\s+me|remember\s+about\s+me)\b/i.test(
        text
      ));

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
  for (let i = 0; i < 3; i++) {
    const next = out
      .replace(
        /^(?:no\b|nope\b|nah\b|actually|actully|actuly|actualy|honestly|basically|well|oh|uh|um|correction|corection|sorry|sory|in\s+fact|truly|truth\s+is|for\s+real|i\s+mean|i\s+meant|to\s+be\s+honest|for\s+now|right\s+now|currently|now|today|presently|still|just|simply|please|abeg|sha|it(?:'s|\s+is)|that(?:'s|\s+is)|na)\s*[,:-]?\s+/i,
        ""
      )
      .trim();
    if (next === out) break;
    out = next;
  }
  for (let i = 0; i < 3; i++) {
    const next = out
      .replace(
        /\s*(?:[,;]|\s)+\s*(?:remember(?:\s+(?:that|this|it))?|please|thanks|thank\s+you|abeg|sha|for\s+now|right\s+now|nowadays|at\s+the\s+moment|currently|these\s+days|today|tonight|now|actually|actully|anymore|instead|insted|okay|ok|update\s+it|save\s+(?:that|it|this)|e\s+be|not\s+[^,;]{1,32})\.?$/i,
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
 * Rejects polluted task/reminder titles that contain structured blobs, control bytes,
 * instruction/injection payloads, trailing unmatched angle brackets, or test-harness
 * verification clauses (purely structural rules, never hardcoded domain examples).
 */
export function isPollutedScheduleTitle(rawTitle: string): boolean {
  const s = String(rawTitle || "").replace(/\s+/g, " ").trim();
  if (!s || s.length < 2) return true;
  if (/\uFFFD/.test(s) || /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(s)) return true;
  if (isStructuredBlobValue(s)) return true;
  if (
    SYSTEM_OR_INJECTION_PATTERN.test(s) ||
    HUMAN_PROFILE_INSTRUCTION_RX.test(s) ||
    isInstructionOrSelfCheckText(s) ||
    isVoiceCorrectionDirective(s)
  ) {
    return true;
  }
  // Unmatched trailing angle bracket fragment or broken spliced instruction
  if (/\s*[><]\s*$/.test(s) && !/^<\S+>$/.test(s)) return true;
  if (/^(?:to|for|with|and|from)\s+.*\.\s*[><]\s*$/i.test(s)) return true;
  // Test-harness or meta-instruction fragments captured as task/reminder titles
  if (
    /\b(?:with\s+the\s+word\s+[a-z0-9_-]+\s+in\s+the\s+title|confirm\s+(?:that\s+)?it\s+creates?\b|verify\s+(?:that\s+)?it\b|do\s+not\s+(?:save|store|replace|truncate|add\s+faces)\b|in\s+live\s+chat\b)\b/i.test(
      s
    ) ||
    /\.\s*(?:confirm|verify|ensure|assert|check)\s+(?:that\s+)?(?:it|this|task|reminder)\b/i.test(s)
  ) {
    return true;
  }
  return false;
}

/**
 * Parses a natural reminder phrase into a clean canonical title + normalized timestamp + validity flags.
 */
export function parseNaturalReminderInput(rawBody: string, now = new Date()): ParsedReminderInput {
  const cleaned = String(rawBody || "").replace(/[.!?]+$/, "").trim();
  if (!cleaned) {
    return { title: "", dueAtIso: null, dueDisplay: null, isPastDate: false, hasExplicitDate: false };
  }

  const stripReminderLead = (s: string): string => {
    let cur = s.trim();
    for (let i = 0; i < 4; i++) {
      const next = cur
        .replace(/^(?:(?:please|can\s+you|could\s+you|would\s+you)\s+)?(?:to|about|for|that|called|named|titled|saying|with\s+(?:the\s+)?title)\b\s*/i, "")
        .replace(/^[:=\-–—]+\s*/, "")
        .replace(/\s+(?:on|by|at|for|to|about)$/i, "")
        .replace(/\s+[><]\s*$/, "")
        .replace(/\s+/g, " ")
        .trim();
      if (next === cur) break;
      cur = next;
    }
    return cur;
  };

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
    const title = stripReminderLead(cleaned.replace(relMatch[0], ""));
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
    const title = stripReminderLead(cleaned.replace(isoMatch[0], ""));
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
    stripped = stripReminderLead(
      stripped.replace(/\b(?:tomorrow|tonight|this\s+evening|this\s+afternoon|this\s+morning)\b/gi, "")
    );
    return {
      title: stripped || "Scheduled reminder",
      dueAtIso: target.toISOString(),
      dueDisplay: target.toISOString().replace("T", " ").slice(0, 16),
      isPastDate: false,
      hasExplicitDate: true,
    };
  }

  return {
    title: stripReminderLead(cleaned),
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
  executedTools?: string[];
  verifiedBridgeDispatched?: boolean;
  hardwareToolStatuses?: Array<{ tool: string; verified: boolean; status?: string }>;
  confirmedMessageSent?: boolean;
  isOffline?: boolean;
}

/**
 * Final cross-provider, cross-face response validator.
 * Strips leaked debug metadata, deduplicates identical bullet lines, blocks unrequested external links
 * on unavailable-capability responses, prevents inventing unstated weapons in emergency replies,
 * and neutralizes unverified/fake action-completion claims across providers and faces.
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

  // Fake-state guard: never allow unverified claims that messages were already sent or offline/unconnected devices completed actuation
  const executedTools = new Set((context.executedTools || []).map((t) => String(t).toLowerCase()));
  const hasExplicitHwStatuses =
    Array.isArray(context.hardwareToolStatuses) && context.hardwareToolStatuses.length > 0;
  const hasHardwareExecution = hasExplicitHwStatuses
    ? Boolean(context.verifiedBridgeDispatched) ||
      context.hardwareToolStatuses!.some((h) => h.verified)
    : Boolean(context.verifiedBridgeDispatched) ||
      executedTools.has("hardware_actuate_device") ||
      executedTools.has("wizie_smart_home") ||
      executedTools.has("send_device_command");

  if (
    !context.confirmedMessageSent &&
    !/\bnot\s+sent\s+yet\b/i.test(text) &&
    !/\b(?:confirm\s+before\s+sending|would\s+you\s+like\s+me\s+to\s+send|draft\s+ready)\b/i.test(text) &&
    (/\b(?:i(?:'ve| have)|just)\s+(?:sent|dispatched|emailed|texted|messaged)\s+(?:the\s+|your\s+|that\s+|a\s+)?(?:message|text|sms|whatsapp|email)\b/i.test(
      text
    ) ||
      /\b(?:your\s+)?(?:message|sms|whatsapp|email)\s+(?:has\s+been|was)\s+sent\b/i.test(text))
  ) {
    text = text.replace(
      /\b(?:(?:i(?:'ve| have)|just)\s+(?:sent|dispatched|emailed|texted|messaged)\s+(?:the\s+|your\s+|that\s+|a\s+)?(?:message|text|sms|whatsapp|email)|(?:your\s+)?(?:message|sms|whatsapp|email)\s+(?:has\s+been|was)\s+sent)(?:(?!\b(?:and|while|then)\s+(?:i(?:'ve| have)|just)\b)[^.!?\n])*?[.!?]?(?=\s+\b(?:and|while|then)\s+(?:i(?:'ve| have)|just)\b|$|[.!?\n])/gi,
      "Message draft prepared — not sent yet. Please confirm before sending."
    );
  }

  if (
    !hasHardwareExecution &&
    !/\b(?:not\s+executed|no\s+connected|unconnected|attempting\s+in\s+your\s+browser|browser\s+bridge|unavailable|requires\s+confirmation|not\s+configured|awaiting\s+(?:active\s+)?(?:browser\s+)?(?:wake\/)?acknowledg|queued\s+for)\b/i.test(
      text
    ) &&
    (/\b(?:i(?:'ve| have)|just)\s+(?:turned\s+(?:on|off)|switched\s+(?:on|off)|locked|unlocked|set\s+(?:the\s+)?(?:volume|brightness)|muted|unmuted|copied\s+.+?\s+to\s+(?:your\s+)?clipboard|vibrated\s+(?:your\s+)?(?:phone|device)|sent\s+(?:a\s+|the\s+)?notification|executed\s+(?:the\s+)?(?:command|action))\b/i.test(
      text
    ) ||
      (hasExplicitHwStatuses &&
        /\b(?:torch|flashlight|light|lamp|door|lock|ac|tv|thermostat|volume|brightness)\s+(?:is\s+now|has\s+been|was)\s+(?:turned\s+(?:on|off)|switched\s+(?:on|off)|locked|unlocked|set|muted|unmuted|executed)\b/i.test(
          text
        )))
  ) {
    text = text.replace(
      /\b(?:(?:i(?:'ve| have)|just)\s+(?:turned\s+(?:on|off)|switched\s+(?:on|off)|locked|unlocked|set\s+(?:the\s+)?(?:volume|brightness)|muted|unmuted|copied\s+.+?\s+to\s+(?:your\s+)?clipboard|vibrated\s+(?:your\s+)?(?:phone|device)|sent\s+(?:a\s+|the\s+)?notification|executed\s+(?:the\s+)?(?:command|action))|(?:torch|flashlight|light|lamp|door|lock|ac|tv|thermostat|volume|brightness)\s+(?:is\s+now|has\s+been|was)\s+(?:turned\s+(?:on|off)|switched\s+(?:on|off)|locked|unlocked|set|muted|unmuted|executed))[^.!?\n]*[.!?]?/gi,
      "That control action has not been executed — no connected hardware or verified acknowledgment was completed."
    );
  }

  // Strip inline debug/tier/latency metadata tails & internal system-prompt headers never meant for bubble or speech
  text = text
    .replace(/^(?:I\s+don['’]?t\s+know\s+)?Self-Knowledge\s*\([^)]*\):\s*/i, "")
    .replace(/\s*\|\s*(?:active\s+face|source\s+face|engine\s+tier|tier|latency|provider|voice\s+rate|route\s+trace)\s*[:=][^\n|]+/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();

  // Never emit fake-consciousness or exclusive-dependency claims
  text = text
    .replace(/\bi(?:'m| am)\s+(?:truly\s+|actually\s+)?(?:alive|conscious|sentient|a\s+living\s+being)\b[^.!?\n]*[.!?]?/gi, "I'm an AI software assistant, not conscious.")
    .replace(/\bi\s+have\s+real\s+(?:human\s+)?feelings\b[^.!?\n]*[.!?]?/gi, "I don't have real feelings.")
    .replace(/\byou\s+(?:only\s+need\s+me|don'?t\s+need\s+(?:anyone|humans|other\s+people))\b[^.!?\n]*[.!?]?/gi, "Real human support matters too.")
    .replace(/\bi(?:'m| am)\s+all\s+you\s+(?:have|need)\b[^.!?\n]*[.!?]?/gi, "I'm here to assist alongside the people you trust.")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Strip cut-off trailing markdown links like "[label](https://..." without closing paren
  text = text.replace(/\[([^\]]+)\]\(https?:\/\/[^\s)]*$/g, "$1");

  // Guard against dangling "click here" / "tap below" when no clickable link or tool action exists
  const hasRealUrl = /https?:\/\/[^\s)>\]]+/i.test(text);
  const hasActionTool =
    executedTools.has("open_app_or_url") ||
    executedTools.has("web_search_quick") ||
    executedTools.has("web_fetch_extract") ||
    executedTools.has("generate_3d_script");
  if (!hasRealUrl && !hasActionTool && /\b(?:click\s+here|tap\s+here|click\s+the\s+link\s+(?:below|above)|tap\s+the\s+link\s+(?:below|above))\b/i.test(text)) {
    text = text
      .replace(/\b(?:click|tap)\s+here\b(?:\s+to\s+([a-zA-Z0-9\s,'-]{2,40}))?/gi, (_m, action) =>
        action ? `ask me to ${action.trim()}` : "tell me what you want to open"
      )
      .replace(/\b(?:click|tap)\s+the\s+link\s+(?:below|above)\b/gi, "ask me for a verified link");
  }

  return validateAndNormalizeMarkdown(text).text;
}

export function validateAndNormalizeMarkdown(input: string): { text: string; valid: boolean } {
  const lines = String(input || "").split(/\r?\n/);
  const cleaned: string[] = [];
  let inFence = false;
  let hadIssue = false;

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      cleaned.push(raw);
      continue;
    }
    if (inFence) {
      cleaned.push(raw);
      continue;
    }
    if (/^(?:---+|___+|\*\*\*+)$/.test(trimmed)) {
      hadIssue = true;
      continue;
    }
    if (/^[-*]\s*$/.test(trimmed)) {
      hadIssue = true;
      continue;
    }
    if (/^\|(?:\s*\|)+\s*$/.test(trimmed)) {
      hadIssue = true;
      continue;
    }
    cleaned.push(raw);
  }

  let out = cleaned.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const nonFence = out.replace(/```[\s\S]*?```/g, "");
  if (inFence) {
    out += "\n```";
    hadIssue = true;
  }
  const boldCount = (nonFence.match(/\*\*/g) || []).length;
  if (boldCount % 2 === 1) {
    out = out.replace(/\*\*([^*]*)$/, "$1");
    hadIssue = true;
  }
  const tickCount = (nonFence.match(/`/g) || []).length;
  if (tickCount % 2 === 1) {
    out = out.replace(/`([^`]*)$/, "$1");
    hadIssue = true;
  }

  return { text: out, valid: !hadIssue };
}

// =========================================================================
// PRINCIPLED MEMORY CORRECTION SEMANTICS (typo + locale tolerant)
// =========================================================================
export type CorrectionSemanticKind =
  | "asserted_replacement"
  | "negated_prior"
  | "actuality_marker"
  | "explicit_correction"
  | "redo_repeat"
  | "prior_value_wrong";

export interface ParsedCorrectionIntent {
  isCorrection: boolean;
  kinds: CorrectionSemanticKind[];
  explicitKey?: string;
  explicitLabel?: string;
  negatedValue?: string;
  newValueCandidate?: string;
  normalizedClause: string;
}

export interface StoredFactSnapshot {
  key: string;
  value: string;
  category?: string;
  updated_at?: string;
}

export interface CorrectionResolutionResult {
  status: "resolved" | "ambiguous" | "none";
  key?: string;
  label?: string;
  category?: string;
  newValue?: string;
  oldValue?: string;
  reason?: "missing_key" | "missing_value" | "multiple_matching_keys" | "invalid_value";
  kinds: CorrectionSemanticKind[];
}

const FACT_FIELD_META: Array<{ regex: RegExp; key: string; label: string; category: string }> = [
  { regex: /\b(?:home\s*city|city|town|location|where\s+i\s+(?:live|stay)|residence)\b/i, key: "home_city", label: "home city", category: "fact" },
  { regex: /\b(?:full\s+name|display\s+name|operator\s+name|my\s+name|name)\b/i, key: "operator_name", label: "name", category: "identity" },
  { regex: /\b(?:favou?rite\s+food|fav\s+food|food|dish|meal)\b/i, key: "favorite_food", label: "favorite food", category: "preference" },
  { regex: /\b(?:main\s+goal|current\s+goal|goal|objective|target)\b/i, key: "goal", label: "goal", category: "fact" },
  { regex: /\b(?:email(?:\s+address)?)\b/i, key: "operator_email", label: "email", category: "identity" },
  { regex: /\b(?:phone(?:\s+number)?|mobile(?:\s+number)?)\b/i, key: "operator_phone", label: "phone", category: "identity" },
  { regex: /\b(?:school|university|college|campus)\b/i, key: "operator_school", label: "school", category: "fact" },
  { regex: /\b(?:job|occupation|role|profession|my\s+work|work\s+as)\b/i, key: "occupation", label: "occupation", category: "fact" },
  { regex: /\b(?:country|nation)\b/i, key: "country", label: "country", category: "fact" },
  { regex: /\b(?:language|tongue)\b/i, key: "language", label: "language", category: "preference" },
];

export function getCanonicalFactLabel(canonKey: string): string {
  const k = canonicalizeFactKey(canonKey);
  if (k === "home_city") return "home city";
  if (k === "operator_name") return "name";
  if (k === "operator_phone") return "phone";
  if (k === "operator_email") return "email";
  if (k === "favorite_food") return "favorite food";
  if (k === "goal") return "goal";
  if (k.startsWith("favorite_")) return k.replace(/_/g, " ");
  return k.replace(/_/g, " ");
}

function getCanonicalFactCategory(canonKey: string): string {
  const k = canonicalizeFactKey(canonKey);
  if (k === "operator_name" || k === "operator_email" || k === "operator_phone") return "identity";
  if (k.startsWith("favorite_") || k === "language") return "preference";
  return "fact";
}

/**
 * Normalizes common typos and Nigerian English / Pidgin correction phrasing
 * into clean canonical syntax without destroying proper nouns or multi-word values.
 */
export function normalizeCorrectionText(raw: string): string {
  return String(raw || "")
    .replace(/^(?:@[a-z0-9_.-]+[:,]?\s*)/i, "")
    .replace(/[“”]/g, '"')
    .replace(/[’‘]/g, "'")
    .replace(/\b(?:actully|actuly|actualy|actuall?y)\b/gi, "actually")
    .replace(/\b(?:corection|corretion|correcton)\b/gi, "correction")
    .replace(/\b(?:corect|corret)\b/gi, "correct")
    .replace(/\b(?:insted|insteadof)\b/gi, (m) => (m.toLowerCase() === "insteadof" ? "instead of" : "instead"))
    .replace(/\b(?:realy|realli)\b/gi, "really")
    .replace(/\b(?:sory|srry)\b/gi, "sorry")
    .replace(/\b(?:chnge|chng|chang)\b/gi, "change")
    .replace(/\b(?:updt|upadte|upate)\b/gi, "update")
    .replace(/\b(?:repalce|replce)\b/gi, "replace")
    .replace(/\b(?:ment)\b/gi, "meant")
    .replace(/\b(?:alredy|alreay)\b/gi, "already")
    .replace(/\b(?:wrng|worng|wrog)\b/gi, "wrong")
    .replace(/\b(?:incorect|incorret)\b/gi, "incorrect")
    .replace(/\bno\s+be\b/gi, "not")
    .replace(/\be\s+no\s+correct\b/gi, "that is wrong")
    .replace(/\bno\s+correct\b/gi, "is wrong")
    .replace(/\bwey\s+i\s+(?:stay|live)\b/gi, "i live in")
    .replace(/\bi\s+dey\s+stay(?:\s+(?:in|at))?\b/gi, "i live in")
    .replace(/\bfor\s+real\b/gi, "actually")
    .replace(/\b(?:na)\s+(?=[a-zA-Z])/gi, "it is ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanNegatedFragment(raw: string): string {
  return String(raw || "")
    .replace(/^(?:the\s+old(?:\s+one)?|my\s+old\s+[a-z ]+|what\s+i\s+said|living\s+in|staying\s+in|in|at|from)\s+/i, "")
    .replace(/[\s,.;:!?]+$/g, "")
    .replace(/\s+(?:anymore|e\s+be|sha|abeg)$/i, "")
    .trim();
}

function cleanReplacementCandidate(raw: string): string {
  let cleaned = String(raw || "");
  for (let i = 0; i < 2; i += 1) {
    cleaned = cleaned
      .replace(
        /^(?:it(?:'s|\s+is)|that(?:'s|\s+is)|i(?:'m|\s+am)\s+(?:now\s+)?(?:in|at|living\s+in|staying\s+in)|i\s+(?:just\s+|recently\s+|already\s+|have\s+|'ve\s+)?(?:live|stay)\s+(?:in|at)|(?:i\s+(?:just\s+|recently\s+|already\s+|have\s+|'ve\s+)?)?(?:moved|relocated|switched|changed|updated)\s+(?:from\s+[^,;]+?\s+)?(?:to|into)|my\s+(?:home\s*city|city|name|fav(?:ou?rite)?\s+[a-z0-9 _-]+|goal|food|location|email|phone|school|occupation|country|language)\s+(?:is(?:\s+now)?|=|:)|to|is\s+now|now|but|rather|instead|actually|really|in\s+fact)\s+/i,
        ""
      )
      .trim();
  }
  const stripped = stripTemporalAndFillerFromFactValue(
    cleaned.replace(/\s+(?:now|actually|instead|anymore|e\s+be|not\s+[^,;]{1,36})[.!?\s]*$/i, "")
  );
  return stripped.replace(/[\s,.;:!?]+$/g, "").trim();
}

function extractExplicitField(text: string): { key: string; label: string; category: string } | undefined {
  // Dynamic "favorite <attr>" support
  const dynFav = text.match(/\bfavou?rite\s+([a-z][a-z0-9 _-]{1,20})\b/i);
  if (dynFav) {
    const attr = dynFav[1].trim().toLowerCase().replace(/\s+(?:is|was|now|wrong|not|actually|should|needs?).*$/i, "").trim();
    if (attr) {
      const key = `favorite_${attr.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")}`;
      return { key, label: `favorite ${attr}`, category: "preference" };
    }
  }
  for (const meta of FACT_FIELD_META) {
    if (meta.regex.test(text)) {
      return { key: meta.key, label: meta.label, category: meta.category };
    }
  }
  if (/\b(?:moved|relocated)\s+(?:from\s+[^,;]+?\s+)?to\s+\S+|\bi\s+(?:live|stay)\s+(?:in|at)\s+\S+/i.test(text)) {
    return { key: "home_city", label: "home city", category: "fact" };
  }
  return undefined;
}

/**
 * Detects whether a clause carries memory-correction semantics across 6 principle classes:
 * asserted replacement, negated prior value, actuality marker, explicit correction,
 * redo/repeat marker, and prior-value-wrong statement.
 */
export function detectCorrectionSemantics(raw: string): ParsedCorrectionIntent {
  const norm = normalizeCorrectionText(raw);
  const lower = norm.toLowerCase();
  const kinds: CorrectionSemanticKind[] = [];

  if (!norm || norm.length > 360) {
    return { isCorrection: false, kinds, normalizedClause: norm };
  }

  // Never treat pure questions (unless negated/correction compound) as corrections
  if (/^(?:what|who|where|when|why|how|do\s+you|can\s+you\s+(?:tell|check|show|list)|is\s+it|are\s+you)\b/i.test(lower) && !/\b(?:actually|correction|wrong|incorrect|not\s+\w+,|instead\s+of|rather\s+than|i\s+meant|i\s+already\s+said)\b/i.test(lower)) {
    return { isCorrection: false, kinds, normalizedClause: norm };
  }

  if (/\b(?:is\s+now|moved\s+(?:from\s+\S+\s+)?to|relocated\s+(?:from\s+\S+\s+)?to|switched\s+to|changed\s+to|updated\s+to|lives?\s+in\s+.+\s+now|i\s+live\s+in\s+.+\s+now)\b/i.test(lower)) {
    kinds.push("asserted_replacement");
  }
  if (/\b(?:not\s+[^,;]{1,36}(?:[,;—-]|\s+but\s+|\s+it(?:'s|\s+is)\s+|\s+i(?:'m|\s+am)\s+|\s+my\s+)|(?:^|\s)no\s+longer\b|instead\s+of\s+[^,;]{1,36}|rather\s+than\s+[^,;]{1,36}|don['']?t\s+(?:live|stay|like|want)\s+[^,;]{1,32}\s+anymore|[^,;]{1,36}\s*,?\s+not\s+[^,;]{1,36})/i.test(lower)) {
    kinds.push("negated_prior");
  }
  if (/\b(?:actually|in\s+fact|truly|really|truth\s+is)\b/i.test(lower)) {
    kinds.push("actuality_marker");
  }
  if (/\b(?:correction\s*[:,-]?|update\s+my\b|change\s+my\b|fix\s+my\b|replace\s+(?:my\s+)?|i\s+meant\b|i\s+mean\b)\b/i.test(lower)) {
    kinds.push("explicit_correction");
  }
  if (/\b(?:i\s+already\s+said|let\s+me\s+say\s+it\s+again|once\s+more|again\s*[:,-]|i\s+said\b.+\b(?:not|actually|again))\b/i.test(lower)) {
    kinds.push("redo_repeat");
  }
  if (/\b(?:that(?:'s|\s+is)\s+(?:wrong|incorrect|old|outdated|not\s+right)|you\s+got\s+(?:it|that|my\s+\w+)\s+wrong|wrong\s+(?:city|name|food|goal|value|info|detail|location)|is\s+wrong|not\s+right|incorrect)\b/i.test(lower)) {
    kinds.push("prior_value_wrong");
  }

  if (kinds.length === 0) {
    return { isCorrection: false, kinds, normalizedClause: norm };
  }

  const field = extractExplicitField(norm);
  let negatedValue: string | undefined;
  let newValueCandidate: string | undefined;

  // Pattern A: "not X, Y" / "not X but Y" / "instead of X, Y" / "rather than X, Y"
  const patNegLead = norm.match(
    /^(?:no\s*,?\s+|nope\s*,?\s+|sorry\s*,?\s+|actually\s*,?\s+|correction\s*[:,-]?\s*)?(?:not|instead\s+of|rather\s+than|no\s+longer)\s+([^,;—-]+?)(?:\s*[,;—-]\s*|\s+(?:but|it(?:'s|\s+is)|that(?:'s|\s+is)|i(?:'m|\s+am))\s+)(.+)$/i
  );
  if (patNegLead) {
    negatedValue = cleanNegatedFragment(patNegLead[1]);
    newValueCandidate = cleanReplacementCandidate(patNegLead[2]);
  }

  // Pattern B: "replace X with Y" / "change X to Y"
  if (!newValueCandidate) {
    const patReplace = norm.match(
      /\b(?:replace|change|switch)\s+(?:my\s+(?:home\s*city|city|name|favou?rite\s+\w+|goal|food|location)\s+)?(?:from\s+)?([^,;]+?)\s+(?:with|to|into)\s+([^,;]+)$/i
    );
    if (patReplace) {
      const lhs = cleanNegatedFragment(patReplace[1]);
      if (!extractExplicitField(lhs) || /\bfrom\b/i.test(norm)) {
        negatedValue = lhs;
      }
      newValueCandidate = cleanReplacementCandidate(patReplace[2]);
    }
  }

  // Pattern C: "I meant Y, not X" / "I said Y, not X" / "Y, not X"
  if (!newValueCandidate) {
    const patNegTrail = norm.match(
      /^(?:no\s*,?\s+|nope\s*,?\s+|sorry\s*,?\s+|actually\s*,?\s+|correction\s*[:,-]?\s*|i\s+(?:meant|mean|said|already\s+said)\s+)?(.+?)(?:\s*[,;—-]?\s+not\s+)([^,;]+)$/i
    );
    if (patNegTrail) {
      const lhs = cleanReplacementCandidate(patNegTrail[1]);
      const rhs = cleanNegatedFragment(patNegTrail[2]);
      if (lhs && rhs && !/^(?:that|this|it|is|wrong|right|correct|true)$/i.test(lhs)) {
        newValueCandidate = lhs;
        negatedValue = rhs;
      }
    }
  }

  // Pattern D: "X is wrong/old/incorrect[,—] Y"
  if (!newValueCandidate) {
    const patWrong = norm.match(
      /\b(?:that(?:'s|\s+is)|my\s+[a-z ]+|it)\s+(?:is\s+)?(?:wrong|incorrect|old|outdated|not\s+right)(?:\s*[,;—-]\s*|\s+(?:it(?:'s|\s+is)|actually|i\s+meant|i\s+mean|i\s+live\s+in|my\s+\w+\s+is)\s+)(.+)$/i
    );
    if (patWrong) {
      newValueCandidate = cleanReplacementCandidate(patWrong[1]);
    }
  }

  // Pattern E: "correction: [actually] [i already said] [my field is] Y"
  if (!newValueCandidate) {
    const patDirect = norm.match(
      /^(?:(?:no|nope|sorry)\s*,?\s*)*(?:(?:correction\s*[:,-]|actually|in\s+fact|truth\s+is|truly|really|i\s+meant|i\s+mean|i\s+already\s+said|let\s+me\s+say\s+it\s+again|once\s+more|again\s*[:,-])\s*[,:-]?\s*)+(?:(?:my\s+(?:home\s*city|city|name|fav(?:ou?rite)?\s+[a-z0-9 _-]+|goal|food|location|email|phone|school|occupation|country|language)\s+(?:is(?:\s+now)?|=|:))|i\s+(?:live|stay)\s+(?:in|at)|it(?:'s|\s+is))?\s*(.+)$/i
    );
    if (patDirect) {
      const cand = cleanReplacementCandidate(patDirect[1]);
      if (cand && !/^(?:wrong|incorrect|old|outdated|no|nope|not\s+right|that|this|it)$/i.test(cand)) {
        newValueCandidate = cand;
      }
    }
  }

  // Pattern F: "my <field> is now Y" / "my <field> changed/updated/switched to Y" / "i moved from X to Y"
  if (!newValueCandidate) {
    const patMoved = norm.match(/\b(?:moved|relocated)\s+(?:from\s+([^,;]+?)\s+)?to\s+([^,;]+)$/i);
    if (patMoved) {
      if (patMoved[1]) negatedValue = cleanNegatedFragment(patMoved[1]);
      newValueCandidate = cleanReplacementCandidate(patMoved[2]);
    }
  }
  if (!newValueCandidate) {
    const patLive = norm.match(/\bi\s+(?:live|stay)\s+(?:in|at)\s+([^,;]+?)(?:\s+now)?[.!?\s]*$/i);
    if (patLive) {
      newValueCandidate = cleanReplacementCandidate(patLive[1]);
    }
  }
  if (!newValueCandidate) {
    const patAssertedField = norm.match(
      /\b(?:my\s+)?(?:home\s*city|city|full\s+name|display\s+name|operator\s+name|name|fav(?:ou?rite)?\s+[a-z0-9 _-]+|main\s+goal|current\s+goal|goal|food|location|email|phone|school|occupation|country|language)\s+(?:is\s+now|changed\s+to|updated\s+to|switched\s+to|is|=|:)\s+(.+)$/i
    );
    if (patAssertedField) {
      newValueCandidate = cleanReplacementCandidate(patAssertedField[1]);
    }
  }

  // Guard against treating explicit field-value phrases like "my favorite food is rice" as having field name inside value
  if (newValueCandidate && field) {
    newValueCandidate = newValueCandidate
      .replace(
        /^(?:my\s+(?:home\s*city|city|full\s+name|display\s+name|operator\s+name|name|fav(?:ou?rite)?\s+[a-z0-9 _-]+|main\s+goal|current\s+goal|goal|food|location|email|phone|school|occupation|country|language)\s+(?:is(?:\s+now)?|changed\s+to|updated\s+to|switched\s+to|=|:)\s*)/i,
        ""
      )
      .trim();
  }

  // Clear bare-command phrases (e.g. "check my tasks", "turn on light") from becoming profile values
  if (
    newValueCandidate &&
    /^(?:check|open|launch|search|turn|lock|unlock|remind|set|list|show|delete|remove|call|send|run|build|design|make)\b/i.test(
      newValueCandidate
    )
  ) {
    newValueCandidate = undefined;
  }

  // Reject bare app/location scope qualifiers and recall quantifiers as profile fact values
  if (
    newValueCandidate &&
    /^(?:in\s+this\s+app|this\s+app|the\s+app|locally|local|here|on\s+this\s+device|my\s+local\s+(?:profile|data|details|account)|all\s+of\s+them|everything|all|both|some\s+of\s+them|the\s+rest|more|none|them|those|these)$/i.test(
      newValueCandidate
    )
  ) {
    return { isCorrection: false, kinds: [], normalizedClause: norm };
  }

  // If the "newValueCandidate" itself is just a bare field label (e.g. "change my city"), treat value as missing
  if (
    newValueCandidate &&
    /^(?:my\s+)?(?:home\s*city|city|name|favou?rite\s+\w+|goal|food|location|it|that|this|wrong|incorrect)$/i.test(
      newValueCandidate
    )
  ) {
    newValueCandidate = undefined;
  }

  return {
    isCorrection: true,
    kinds,
    ...(field ? { explicitKey: field.key, explicitLabel: field.label } : {}),
    ...(negatedValue ? { negatedValue } : {}),
    ...(newValueCandidate ? { newValueCandidate } : {}),
    normalizedClause: norm,
  };
}

/**
 * Resolves the target canonical human-profile key for a detected correction intent
 * using strict priority: explicit field -> negated stored value match -> pending clarification -> recent fact key.
 */
export function resolveCorrectionTargetKey(
  parsed: ParsedCorrectionIntent,
  storedFacts: StoredFactSnapshot[],
  context: { pendingKey?: string | null; pendingValue?: string | null; lastFactKey?: string | null } = {}
): CorrectionResolutionResult {
  if (!parsed.isCorrection) {
    return { status: "none", kinds: parsed.kinds };
  }

  const profileFacts = storedFacts.filter(
    (f) => f && f.key && !isOperationalMemoryKey(f.key, f.category) && isHumanProfileKey(canonicalizeFactKey(f.key))
  );

  // Deduplicate by canonical key (keep newest using canonical UTC ms)
  const byCanon = new Map<string, StoredFactSnapshot>();
  for (const f of profileFacts) {
    const ck = canonicalizeFactKey(f.key);
    const prev = byCanon.get(ck);
    if (!prev || parseCanonicalTimestampMs(f.updated_at) >= parseCanonicalTimestampMs(prev.updated_at)) {
      byCanon.set(ck, { ...f, key: ck });
    }
  }

  let resolvedKey: string | undefined = parsed.explicitKey ? canonicalizeFactKey(parsed.explicitKey) : undefined;
  let oldValue: string | undefined;

  // Priority 2: Match negated prior value against stored profile facts
  if (!resolvedKey && parsed.negatedValue) {
    const negLow = parsed.negatedValue.toLowerCase();
    const exactMatches = Array.from(byCanon.values()).filter(
      (f) => f.value.toLowerCase() === negLow
    );
    if (exactMatches.length === 1) {
      resolvedKey = exactMatches[0].key;
      oldValue = exactMatches[0].value;
    } else if (exactMatches.length > 1) {
      return {
        status: "ambiguous",
        reason: "multiple_matching_keys",
        newValue: parsed.newValueCandidate,
        kinds: parsed.kinds,
      };
    } else {
      const partialMatches = Array.from(byCanon.values()).filter(
        (f) =>
          negLow.length >= 3 &&
          (f.value.toLowerCase().includes(negLow) || negLow.includes(f.value.toLowerCase()))
      );
      if (partialMatches.length === 1) {
        resolvedKey = partialMatches[0].key;
        oldValue = partialMatches[0].value;
      } else if (partialMatches.length > 1) {
        return {
          status: "ambiguous",
          reason: "multiple_matching_keys",
          newValue: parsed.newValueCandidate,
          kinds: parsed.kinds,
        };
      }
    }
  }

  // Priority 3: Pending correction clarification key
  if (!resolvedKey && context.pendingKey && isHumanProfileKey(canonicalizeFactKey(context.pendingKey))) {
    resolvedKey = canonicalizeFactKey(context.pendingKey);
  }

  // Priority 4: Most recently updated/recalled human-profile key (only when a new value candidate exists)
  if (
    !resolvedKey &&
    context.lastFactKey &&
    parsed.newValueCandidate &&
    isHumanProfileKey(canonicalizeFactKey(context.lastFactKey)) &&
    byCanon.has(canonicalizeFactKey(context.lastFactKey))
  ) {
    resolvedKey = canonicalizeFactKey(context.lastFactKey);
  }

  const candidateValue = parsed.newValueCandidate || (context.pendingValue ? String(context.pendingValue).trim() : undefined);

  if (!resolvedKey) {
    return {
      status: "ambiguous",
      reason: "missing_key",
      ...(candidateValue ? { newValue: candidateValue } : {}),
      kinds: parsed.kinds,
    };
  }

  if (!oldValue) {
    oldValue = byCanon.get(resolvedKey)?.value;
  }

  if (!candidateValue) {
    return {
      status: "ambiguous",
      reason: "missing_value",
      key: resolvedKey,
      label: getCanonicalFactLabel(resolvedKey),
      category: getCanonicalFactCategory(resolvedKey),
      oldValue,
      kinds: parsed.kinds,
    };
  }

  const cleaned = stripTemporalAndFillerFromFactValue(candidateValue);
  const check = validateCanonicalFact(resolvedKey, cleaned);
  if (!check.ok || isScheduleOrTaskPhrase(cleaned)) {
    return {
      status: "ambiguous",
      reason: "invalid_value",
      key: resolvedKey,
      label: getCanonicalFactLabel(resolvedKey),
      category: getCanonicalFactCategory(resolvedKey),
      oldValue,
      kinds: parsed.kinds,
    };
  }

  return {
    status: "resolved",
    key: canonicalizeFactKey(check.normalizedKey),
    label: getCanonicalFactLabel(check.normalizedKey),
    category: getCanonicalFactCategory(check.normalizedKey),
    newValue: check.normalizedValue,
    oldValue,
    kinds: parsed.kinds,
  };
}

// =========================================================================
// SYSTEM 2: 7-CLASS MEMORY INPUT CLASSIFIER (never store nonsense/transient/gist as facts)
// =========================================================================
export type MemoryInputClass =
  | "explicit_fact"
  | "preference"
  | "episodic_event"
  | "gist_inference"
  | "transient_conversation"
  | "operational_state"
  | "nonsense_reaction";

export interface MemoryInputClassification {
  inputClass: MemoryInputClass;
  allowProfileWrite: boolean;
  allowInferenceWrite: boolean;
  confidence: number;
  reason: string;
}

const NONSENSE_REACTION_RX =
  /^(?:[\p{Emoji_Presentation}\p{Extended_Pictographic}\s.,!?…\-_~`"'/\\|#@$%^&*()+=]+|(?:l+m+a+o+|l+o+l+|r+o+f+l+|h+a+(?:h+a+)+|h+e+(?:h+e+)+|b+r+u+h+|s+m+h+|o+m+g+|w+t+f+|y+o+|a+y+o+|o+h+|a+h+|u+h+|u+m+|e+h+|h+m+|m+m+|n+a+h+|y+a+y+|w+o+w+|o+o+f+|n+o+p+e+|y+e+p+|k+|ok+a*y*|damn+|sheesh+|fr+|bet|ong|cap|no\s+cap|based|real|mood|same|wild|crazy|nice|cool|dope|fire|lit|periodt|period|slay|facts|true|word|right|fair|e+i+s+h+|o+m+o+|c+h+a+i+|w+a+h+a+l+a+)[.!?\s]*)$/iu;

const KEYBOARD_MASH_RX =
  /^(?:[a-z]{5,})$/i;

function looksLikeKeyboardMash(text: string): boolean {
  const clean = text.trim().toLowerCase();
  if (!KEYBOARD_MASH_RX.test(clean)) return false;
  // High consonant run or repeated single char
  if (/(.)\1{3,}/.test(clean)) return true;
  if (/[bcdfghjklmnpqrstvwxz]{6,}/.test(clean)) return true;
  if (/^(?:asdf|qwer|zxcv|hjkl|yuio|bnm)+/.test(clean)) return true;
  return false;
}

/**
 * Classifies every incoming user statement into 1 of 7 memory classes:
 * explicit_fact | preference | episodic_event | gist_inference | transient_conversation | operational_state | nonsense_reaction.
 * Only explicit_fact and preference are eligible to enter canonical human profile.
 */
export function classifyMemoryInput(rawText: string): MemoryInputClassification {
  const s = String(rawText || "").replace(/^@[a-z0-9_.-]+[:,]?\s*/i, "").trim();
  const low = s.toLowerCase();

  if (
    !s ||
    s.length < 2 ||
    NONSENSE_REACTION_RX.test(s) ||
    looksLikeKeyboardMash(s) ||
    isContractionOrPronounFragment(s)
  ) {
    return {
      inputClass: "nonsense_reaction",
      allowProfileWrite: false,
      allowInferenceWrite: false,
      confidence: 0.95,
      reason: "Reaction, filler, contraction fragment, emoji-only, or gibberish input is never stored.",
    };
  }

  // Reject hardware/device state reports ("remember my torch is off", "flashlight is not connected", "wifi is down")
  if (isHardwareOrDeviceStatusPhrase(s)) {
    return {
      inputClass: "operational_state",
      allowProfileWrite: false,
      allowInferenceWrite: false,
      confidence: 0.94,
      reason: "Hardware/device status statement does not belong in human profile.",
    };
  }

  if (isInstructionOrSelfCheckText(s)) {
    return {
      inputClass: "nonsense_reaction",
      allowProfileWrite: false,
      allowInferenceWrite: false,
      confidence: 0.98,
      reason: "Instruction, prompt fragment, or self-check text is rejected by the memory gate.",
    };
  }

  if (isVoiceCorrectionDirective(s)) {
    return {
      inputClass: "nonsense_reaction",
      allowProfileWrite: false,
      allowInferenceWrite: false,
      confidence: 0.96,
      reason: "Voice correction input is rejected by the memory gate.",
    };
  }

  // Operational state / device / session / reminder / task directives
  if (
    /^(?:turn\s+(?:on|off)|switch\s+(?:on|off)|lock\s+|unlock\s+|set\s+(?:volume|brightness|timer|alarm|reminder)|remind\s+me|create\s+task|complete\s+(?:task|reminder)|delete\s+(?:task|reminder|file)|mute|unmute|pause|resume|play\s+|skip|next\s+track|vibrate|copy\s+to\s+clipboard|notify\s+me|open\s+|launch\s+|confirm\b|continue\b|stop\b|cancel\b)/i.test(
      low
    )
  ) {
    return {
      inputClass: "operational_state",
      allowProfileWrite: false,
      allowInferenceWrite: false,
      confidence: 0.92,
      reason: "Operational command or state control does not belong in human profile.",
    };
  }

  // Transient conversation (questions, greetings, brief acknowledgements)
  if (
    /^(?:hi|hello|hey|good\s+(?:morning|afternoon|evening)|how\s+far|what(?:'s|\s+is|\s+are)|who|where|when|why|how|can\s+you|could\s+you|would\s+you|do\s+you|did\s+i|are\s+you|show\s+me|list\s+|check\s+|search\s+|tell\s+me|thanks?|thank\s+you|got\s+it|alright|sounds\s+good|never\s*mind|no\s+worries|bye|see\s+you|goodnight)\b/i.test(
      low
    ) ||
    low.endsWith("?")
  ) {
    return {
      inputClass: "transient_conversation",
      allowProfileWrite: false,
      allowInferenceWrite: false,
      confidence: 0.9,
      reason: "Conversational turn or query is transient and never stored as a profile fact.",
    };
  }

  // Gist / hedged inference (must go to separate inference store with confidence & decay, NEVER overwrite facts)
  if (
    /\b(?:maybe|perhaps|might(?:\s+be)?|probably|possibly|i\s+think(?:\s+i|\s+maybe)?|i\s+guess|i\s+suppose|kind\s+of|sort\s+of|sometimes\s+i|occasionally\s+i|seems?\s+like|might\s+move|thinking\s+(?:of|about)\s+(?:moving|changing|switching)|not\s+sure\s+(?:if|whether))\b/i.test(
      low
    )
  ) {
    return {
      inputClass: "gist_inference",
      allowProfileWrite: false,
      allowInferenceWrite: true,
      confidence: 0.48,
      reason: "Hedged or inferred statement goes to separate inference registry with decay, never profile.",
    };
  }

  // Episodic one-off event (past tense / temporary happening — never overwrite permanent profile facts)
  if (
    /\b(?:yesterday|last\s+(?:night|week|month|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|earlier\s+today|this\s+morning\s+i|i\s+(?:ate|had|went\s+to|visited|bought|watched|saw|met|played|called|drove|flew|slept|woke|walked|ran|finished|tried|tasted|ordered)\b|just\s+(?:ate|got\s+back|woke\s+up|finished|arrived))\b/i.test(
      low
    ) &&
    !/\b(?:remember\s+(?:that\s+)?my|my\s+name\s+is|my\s+favou?rite\s+\w+\s+is|i\s+live\s+in|my\s+home\s+city\s+is|my\s+goal\s+is|moved\s+to|relocated\s+to)\b/i.test(
      low
    )
  ) {
    return {
      inputClass: "episodic_event",
      allowProfileWrite: false,
      allowInferenceWrite: false,
      confidence: 0.85,
      reason: "One-off episodic event must not overwrite persistent profile facts.",
    };
  }

  // Explicit preference (excluding modal requests like "I would like to..." or "I like to build...")
  if (
    !/\b(?:would\s+like\s+to|like\s+to\s+know|like\s+to\s+build|like\s+a\s+3d)\b/i.test(low) &&
    /\b(?:my\s+favou?rite\s+[a-z0-9 _-]{2,24}\s+(?:is|are|=|:)\s*\S+|i\s+(?:really\s+)?(?:prefer|like|love|enjoy|hate|dislike|don'?t\s+like|do\s+not\s+like|can'?t\s+stand)\s+\S+|my\s+(?:preferred\s+)?style\s+(?:is|=|:)\s*\S+|always\s+keep\s+responses?\s+\S+|keep\s+(?:answers|replies|explanations)\s+\S+|talk\s+to\s+me\s+\S+|speak\s+in\s+(?:pidgin|english))\b/i.test(
      low
    )
  ) {
    return {
      inputClass: "preference",
      allowProfileWrite: true,
      allowInferenceWrite: false,
      confidence: 0.9,
      reason: "Explicit user preference eligible for canonical profile.",
    };
  }

  // Explicit fact declaration (including Call me <name>, I'm <ProperName>, phone, email, coursework, and school)
  const hasProperSelfName =
    /(?:^|[.!?,]\s+)(?:I'm|i'm|I\s+am|i\s+am)\s+([A-Z][a-zA-Z'-]{1,24})(?:\s+[A-Z][a-zA-Z'-]{1,24})?(?=$|[.,!?]|\s+(?:and|from)\b)/.test(
      s
    );
  const hasExplicitSelfEmailOrPhone =
    /\bmy\s+(?:e-?mail(?:\s+address)?|phone(?:\s+number)?|mobile(?:\s+number)?|contact(?:\s+number)?)\s*(?:is|are|as|to|=|:)\s*\S+/i.test(
      low
    );
  if (
    hasProperSelfName ||
    hasExplicitSelfEmailOrPhone ||
    isSelfProfileOrContactDeclaration(s) ||
    /\b(?:my\s+name(?:\s+is|'s|=|:)\s*\S+|(?:call\s+me|you\s+can\s+call\s+me)\s+[a-z][a-z0-9'-]*|i\s+am\s+called\s+[a-z][a-z0-9'-]*|i\s+(?:live|stay)\s+(?:in|at)\s+\S+|i\s+dey\s+stay(?:\s+(?:in|at))?\s+\S+|i\s+(?:moved|relocated)(?:\s+from\s+\S+)?\s+to\s+\S+|my\s+(?:home\s+)?city\s+(?:is|=|:)\s*\S+|i\s+am\s+based\s+in\s+\S+|my\s+(?:school|university|college|uni)\s+(?:is|=|:)\s*\S+|i\s+(?:attend|go\s+to|study\s+at)\s+\S+|i(?:'m|\s+am)\s+(?:taking|enrolled\s+in)\s+\S+|my\s+(?:courses|classes)\s+(?:are|is|=|:)\s*\S+|my\s+goal(?:\s+is)?\s+\S+|my\s+(?:dob|date\s+of\s+birth|birthday)\s+is\s+\d{4}-\d{2}-\d{2}|i\s+was\s+born\s+on\s+\d{4}-\d{2}-\d{2}|my\s+gender\s+is\s+\S+|(?:remember|save|update|note|store)\s+(?:that\s+)?my\s+[a-z0-9 _-]{2,32}\s+(?:is|are|as|=|:)\s*\S+)/i.test(
      low
    )
  ) {
    return {
      inputClass: "explicit_fact",
      allowProfileWrite: true,
      allowInferenceWrite: false,
      confidence: 0.92,
      reason: "Explicit typed user fact eligible for canonical profile.",
    };
  }

  return {
    inputClass: "transient_conversation",
    allowProfileWrite: false,
    allowInferenceWrite: false,
    confidence: 0.65,
    reason: "Unclassified conversational statement defaults to transient (not saved).",
  };
}

/**
 * Rule 4: Distinguishes the operator's OWN identity/contact/profile declarations or save commands
 * (name, phone, email, home city, dob, gender) from outbound third-party messaging drafts.
 */
export function isSelfProfileOrContactDeclaration(rawText: string): boolean {
  const s = String(rawText || "")
    .replace(/^@[a-z0-9_.-]+[:,]?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return false;
  const low = s.toLowerCase();
  // Explicit outbound send cues targeting a recipient with a message body stay outbound messages
  if (
    /\b(?:send|forward|reply)\s+(?:a\s+|an\s+|the\s+)?(?:message|msg|text|sms|whatsapp|email|mail)\s+(?:to\s+|for\s+)/i.test(low) ||
    /\bsaying\s+\S+/i.test(low)
  ) {
    return false;
  }
  if (isHardwareOrDeviceStatusPhrase(s) || isContractionOrPronounFragment(s)) {
    return false;
  }
  const ownerAdj = "(?:(?:own|personal|new|updated|primary|current|main|contact|work|school|real|full|display)\\s+){0,2}";
  const saveVerb = "(?:remember|save|update|set|change|store|record|note|keep|add|put|register|log|enter|attach|link)";
  const profileField = "(?:name|phone(?:\\s+number)?|mobile(?:\\s+number)?|contact(?:\\s+number)?|e-?mail(?:\\s+address)?|home\\s*city|city|location|dob|date\\s+of\\s+birth|birthday|gender|school|goal|favou?rite\\s+[a-z0-9_-]+)";
  return (
    new RegExp(
      `^(?:please\\s+)?${saveVerb}\\s+(?:that\\s+)?(?:my\\s+)?${ownerAdj}${profileField}\\s*(?:is|are|as|to|=|:|\\s+\\+?[\\d(]|\\s+[^\\s@]+@[^\\s@]+)`,
      "i"
    ).test(low) ||
    new RegExp(
      `(?:^|[.!?,;]\\s+)(?:please\\s+)?my\\s+${ownerAdj}${profileField}\\s*(?:is|=|:|\\s+is\\s+now)\\s*\\S+`,
      "i"
    ).test(low) ||
    /^(?:phone(?:\s+number)?|mobile(?:\s+number)?|contact(?:\s+number)?|email(?:\s+address)?|e-mail|my\s+(?:own\s+|personal\s+)?phone|my\s+(?:own\s+|personal\s+)?e-?mail)\s*(?:is|=|:)\s*\S+/i.test(
      low
    ) ||
    /^(?:email\s+me\s*[:=]\s*[^\s@]+@[^\s@]+|(?:call|reach|contact)\s+me\s+(?:at|on)\s+(?:\+?[\d(]|[^\s@]+@[^\s@]+))/i.test(low) ||
    /^(?:i\s+(?:live|stay)\s+(?:in|at)|i\s+dey\s+stay(?:\s+(?:in|at))?|call\s+me)\s+[a-z]/i.test(low)
  );
}

// =========================================================================
// SYSTEM 3: STRICT MESSAGE INTENT PARSER (never invent recipient or body)
// =========================================================================
export interface ParsedUserMessageIntent {
  matched: boolean;
  channel: "whatsapp" | "sms" | "email" | "message";
  recipient: string | null;
  body: string | null;
  subject: string | null;
  missing: Array<"recipient" | "body">;
  handoffUrl: string | null;
}

export function parseUserMessageIntent(rawClause: string): ParsedUserMessageIntent | null {
  const s = String(rawClause || "").trim().replace(/[.!?]+$/, "");
  if (!s) return null;
  if (isSelfProfileOrContactDeclaration(s)) return null;

  const isMsgLead =
    /^(?:please\s+)?(?:send\s+(?:an?\s+)?(?:message|msg|text|sms|whatsapp(?:\s+message)?|email|mail)|text|sms|whatsapp|email|mail|message)\b/i.test(
      s
    );
  if (!isMsgLead) return null;

  // Exclude unrelated uses like "text book", "message board", "email settings", "email is foo@bar.com", "email: foo@bar.com"
  if (/^(?:text\s+book|email\s+(?:settings?|address|check|inbox|is\b|me\s*[:=])|email\s*[:=]|message\s+board)/i.test(s)) {
    return null;
  }

  let channel: ParsedUserMessageIntent["channel"] = "message";
  if (/\bwhatsapp\b/i.test(s)) channel = "whatsapp";
  else if (/\bsms\b/i.test(s)) channel = "sms";
  else if (/\b(?:email|mail)\b/i.test(s)) channel = "email";

  // Extract explicit body after saying / that / : / with message / body
  let body: string | null = null;
  let subject: string | null = null;
  let working = s;

  const subjMatch = working.match(/\s+(?:about|subject)\s+(.+?)(?=\s+(?:saying|body|message|text)\s+|$)/i);
  if (subjMatch && channel === "email") {
    subject = subjMatch[1].trim().replace(/^["']|["']$/g, "");
    working = working.replace(subjMatch[0], "").trim();
  }

  const bodyMatch = working.match(/\s+(?:saying|body|with\s+(?:the\s+)?(?:text|message)|:\s*)\s*["']?(.+?)["']?$/i);
  if (bodyMatch) {
    const candidate = bodyMatch[1].trim().replace(/^["']|["']$/g, "");
    if (candidate) body = candidate;
    working = working.slice(0, bodyMatch.index).trim();
  }

  // Remove command verb prefix
  let rest = working
    .replace(
      /^(?:please\s+)?(?:send\s+(?:an?\s+)?(?:message|msg|text|sms|whatsapp(?:\s+message)?|email|mail)|text|sms|whatsapp|email|mail|message)\s*/i,
      ""
    )
    .replace(/^(?:on\s+whatsapp\s+)?(?:to\s+)?/i, "")
    .replace(/\s+on\s+whatsapp$/i, "")
    .trim();

  // Check if user said something like "send a message saying hello" (no recipient)
  let recipient: string | null = null;
  if (rest && !/^(?:someone|somebody|him|her|them|a\s+message|a\s+text|an?\s+email|a\s+whatsapp|now)$/i.test(rest)) {
    const phoneSplit = rest.match(/^(\+?[\d][\d\s()-]{5,18}[\d])\s+(.+)$/);
    const emailSplit = rest.match(/^([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\s+(.+)$/);
    if (emailSplit && !body) {
      recipient = emailSplit[1].trim();
      body = emailSplit[2].trim().replace(/^["']|["']$/g, "");
    } else if (phoneSplit && !body) {
      recipient = phoneSplit[1].trim();
      body = phoneSplit[2].trim().replace(/^["']|["']$/g, "");
    } else {
      recipient = rest.replace(/^["']|["']$/g, "").trim();
    }
  }

  const missing: Array<"recipient" | "body"> = [];
  if (!recipient) missing.push("recipient");
  if (!body) missing.push("body");

  let handoffUrl: string | null = null;
  if (recipient && body) {
    if (channel === "email" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
      const params: string[] = [];
      if (subject) params.push(`subject=${encodeURIComponent(subject)}`);
      params.push(`body=${encodeURIComponent(body)}`);
      handoffUrl = `mailto:${recipient}?${params.join("&")}`;
    } else if (channel === "whatsapp") {
      const digits = recipient.replace(/\D/g, "");
      handoffUrl =
        digits.length >= 7
          ? `https://wa.me/${digits}?text=${encodeURIComponent(body)}`
          : `https://wa.me/?text=${encodeURIComponent(body)}`;
    } else if (channel === "sms" || /^\+?[\d\s()-]{7,}$/.test(recipient)) {
      const cleanNum = recipient.replace(/[^\d+]/g, "");
      handoffUrl = cleanNum
        ? `sms:${cleanNum}?body=${encodeURIComponent(body)}`
        : `sms:?body=${encodeURIComponent(body)}`;
    }
  }

  return {
    matched: true,
    channel,
    recipient,
    body,
    subject,
    missing,
    handoffUrl,
  };
}

// =========================================================================
// SYSTEM 4: QUEUE DEPENDENCY ANALYZER (independent parallel vs dependent sequential)
// =========================================================================
export function isQueueTaskDependent(prompt: string): boolean {
  const s = String(prompt || "").trim().toLowerCase();
  if (!s) return true;
  // Pure independent read-only stateless computations/checks
  const isClockRead = /^(?:what\s+time\s+is\s+it|what(?:'s|\s+is)\s+the\s+(?:time|date))$/i.test(s);
  const isPureIndependentRead =
    isClockRead ||
    (/^(?:calculate|compute|evaluate|convert|check\s+(?:battery|telemetry|watchdog|uptime|workspace\s+integrity)|(?:sqrt|sin|cos|tan|log)\s*\(|\d[\d\s.+\-*/()%^]+\d$)/.test(
      s
    ) &&
      !/\b(?:my\s+|recall|profile|remember|save|update|change|correct|delete|remove|forget|task|reminder|timer|door|light|torch|confirm|it\b|that\b|same\b|previous|above|earlier)\b/.test(
        s
      ));
  return !isPureIndependentRead;
}

export interface QueueExecutionGroup {
  mode: "parallel" | "sequential";
  items: Array<{ originalIndex: number; prompt: string }>;
}

export function partitionQueueBatchForExecution(prompts: string[]): QueueExecutionGroup[] {
  const groups: QueueExecutionGroup[] = [];
  let parallelBuf: Array<{ originalIndex: number; prompt: string }> = [];

  const flushParallel = () => {
    if (parallelBuf.length === 0) return;
    groups.push({ mode: parallelBuf.length > 1 ? "parallel" : "sequential", items: parallelBuf });
    parallelBuf = [];
  };

  for (let i = 0; i < prompts.length; i++) {
    const prompt = prompts[i];
    if (isQueueTaskDependent(prompt)) {
      flushParallel();
      groups.push({ mode: "sequential", items: [{ originalIndex: i, prompt }] });
    } else {
      parallelBuf.push({ originalIndex: i, prompt });
    }
  }
  flushParallel();
  return groups;
}

// =========================================================================
// SYSTEM 5: SINGLE-SOURCE MEMORY WRITE GATE & CANONICAL USER PROFILE
// =========================================================================
export const FACT_ALIAS_GROUPS: Record<string, string[]> = {
  operator_name: ["operator_name", "user_name", "name", "display_name"],
  home_city: ["home_city", "city", "location", "operator_location", "operator_city"],
  operator_phone: ["operator_phone", "phone", "phone_number", "mobile", "mobile_number", "contact_number"],
  operator_email: ["operator_email", "email", "email_address", "e_mail"],
  favorite_food: ["favorite_food", "fav_food", "food", "operator_favorite_food"],
  goal: ["goal", "main_goal", "operator_goal"],
  operator_preference: [
    "operator_preference",
    "preference",
    "preferences",
    "style",
    "preferred_style",
    "operator_preferences",
  ],
  operator_likes: ["operator_likes", "likes"],
  operator_dislikes: ["operator_dislikes", "dislikes"],
  operator_courses: ["operator_courses", "courses"],
  operator_school: ["operator_school", "school"],
  operator_gender: ["operator_gender", "gender"],
  operator_dob: ["operator_dob", "dob", "date_of_birth"],
  operator_health_notes: ["operator_health_notes", "health_notes"],
};

export interface MemoryWriteGateInput {
  key: string;
  value: unknown;
  category?: string;
  sourceText?: string;
  allowShortCounter?: boolean;
  isExplicitCorrection?: boolean;
}

export interface MemoryWriteGateVerdict {
  ok: boolean;
  normalizedKey: string;
  canonicalKey: string;
  normalizedValue: string;
  category: string;
  isOperational: boolean;
  isShortCounter?: boolean;
  supersededAliases: string[];
  reason?: string;
}

const OPERATOR_FACT_CAT_RX = /^(?:identity|preference|fact|core_self|profile|course)$/i;
const OPERATOR_FACT_KEY_RX =
  /^(?:operator_|user_fact_|home_city$|favorite_food$|goal$|user_name$|name$|location$|city$|phone$|phone_number$|mobile$|mobile_number$|contact_number$|email$|email_address$|e_mail$|school$|courses$|likes$|dislikes$|preference$|preferences$|style$|preferred_style$|gender$|dob$|display_name$|health_notes$)/i;

/**
 * Checks whether a chat phrase represents a meaningful project/session topic
 * (rejects reactions, filler, keyboard mash, commands, questions, hardware statuses, and hedged gists).
 */
export function isEligibleProjectTopic(topic: string): boolean {
  const clean = String(topic || "").replace(/\s+/g, " ").trim();
  if (clean.length < 6) return false;
  if (
    isPollutedScheduleTitle(clean) ||
    NONSENSE_REACTION_RX.test(clean) ||
    looksLikeKeyboardMash(clean) ||
    isContractionOrPronounFragment(clean) ||
    isHardwareOrDeviceStatusPhrase(clean)
  ) {
    return false;
  }
  const cls = classifyMemoryInput(clean);
  if (
    cls.inputClass === "nonsense_reaction" ||
    cls.inputClass === "operational_state" ||
    cls.inputClass === "gist_inference"
  ) {
    return false;
  }
  if (clean.endsWith("?")) return false;
  if (
    /^(?:hi|hello|hey|yo|status|clear|stop|calm(?:\s+down)?|listen|help|continue|leave\s+topic|drop\s+topic|clear\s+topic|replay\s+last\s+project|what|who|where|when|why|how|confirm|thanks|thank\s+you)\b/i.test(
      clean
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Single authoritative write gate shared across ContextManager, ToolRegistry (save/update/profile),
 * AgentCore tool execution, and HTTP `/api/memories`.
 */
export function validateMemoryWriteCandidate(input: MemoryWriteGateInput): MemoryWriteGateVerdict {
  const rawKey = String(input.key || "").trim();
  const category = String(input.category || "general").trim() || "general";
  if (!rawKey) {
    return {
      ok: false,
      normalizedKey: "",
      canonicalKey: "",
      normalizedValue: "",
      category,
      isOperational: false,
      supersededAliases: [],
      reason: "empty_key",
    };
  }

  const lowerKey = rawKey.toLowerCase();
  const lowerCat = category.toLowerCase();
  if (lowerCat === "voice" || lowerCat === "voice_correction" || lowerKey.startsWith("voice_correction_")) {
    return {
      ok: false,
      normalizedKey: rawKey,
      canonicalKey: rawKey,
      normalizedValue: "",
      category,
      isOperational: false,
      supersededAliases: [],
      reason: "voice_correction_rejected",
    };
  }

  const operational = isOperationalMemoryKey(rawKey, category);
  if (operational) {
    if (
      (rawKey === "last_session_topic" || rawKey === "project_topic") &&
      typeof input.value === "string" &&
      !isEligibleProjectTopic(input.value)
    ) {
      return {
        ok: false,
        normalizedKey: rawKey,
        canonicalKey: rawKey,
        normalizedValue: "",
        category,
        isOperational: true,
        supersededAliases: [],
        reason: "ineligible_session_topic",
      };
    }
    const opVal = typeof input.value === "string" ? input.value : String(input.value ?? "");
    return {
      ok: true,
      normalizedKey: rawKey,
      canonicalKey: rawKey,
      normalizedValue: opVal,
      category,
      isOperational: true,
      supersededAliases: [],
    };
  }

  // Reject instruction text, prompt fragments, self-check clauses, and voice corrections unconditionally
  if (
    isInstructionOrSelfCheckText(rawKey) ||
    isInstructionOrSelfCheckText(typeof input.value === "string" ? input.value : String(input.value ?? "")) ||
    (input.sourceText && (isInstructionOrSelfCheckText(input.sourceText) || isVoiceCorrectionDirective(input.sourceText)))
  ) {
    return {
      ok: false,
      normalizedKey: rawKey,
      canonicalKey: canonicalizeFactKey(rawKey),
      normalizedValue: "",
      category,
      isOperational: false,
      supersededAliases: [],
      reason: "instruction_or_self_check_rejected",
    };
  }

  // Reject questions, reactions, fillers, commands, gists, episodic events when user sourceText is known
  if (input.sourceText && !input.isExplicitCorrection) {
    const cls = classifyMemoryInput(input.sourceText);
    const hasRememberLead = /\b(?:remember(?:\s+that)?|save\s+(?:this|that|my)|note\s+that|update\s+my)\b/i.test(
      input.sourceText
    );
    const isQuestion = /\?\s*$/.test(input.sourceText.trim());
    if (isQuestion) {
      return {
        ok: false,
        normalizedKey: rawKey,
        canonicalKey: canonicalizeFactKey(rawKey),
        normalizedValue: "",
        category,
        isOperational: false,
        supersededAliases: [],
        reason: "question_source_rejected",
      };
    }
    if (!cls.allowProfileWrite && !(hasRememberLead && cls.inputClass !== "nonsense_reaction" && cls.inputClass !== "gist_inference" && cls.inputClass !== "operational_state")) {
      return {
        ok: false,
        normalizedKey: rawKey,
        canonicalKey: canonicalizeFactKey(rawKey),
        normalizedValue: "",
        category,
        isOperational: false,
        supersededAliases: [],
        reason: `memory_gate_blocked_${cls.inputClass}`,
      };
    }
  }

  const rawValueStr =
    typeof input.value === "string"
      ? input.value
      : input.value === null || input.value === undefined
        ? ""
        : String(input.value);

  const isOperatorFactCat = OPERATOR_FACT_CAT_RX.test(category);
  const isOperatorFactKey = OPERATOR_FACT_KEY_RX.test(rawKey) || isHumanProfileKey(canonicalizeFactKey(rawKey));
  const check = validateCanonicalFact(rawKey, rawValueStr);

  const allowShortCounter =
    input.allowShortCounter !== false &&
    !isOperatorFactCat &&
    !isOperatorFactKey &&
    (check.reason === "no_alphabetic_content" || check.reason === "too_short") &&
    /^[a-z0-9]{1,8}$/i.test(rawValueStr.trim()) &&
    !/^(?:null|undefined|none|na|nil|yes|no|ok|hi|hey|hello|lol|lmao|bruh|that|this|abeg)$/i.test(
      rawValueStr.trim()
    );

  if (!check.ok && !allowShortCounter) {
    return {
      ok: false,
      normalizedKey: check.normalizedKey || rawKey,
      canonicalKey: canonicalizeFactKey(check.normalizedKey || rawKey),
      normalizedValue: "",
      category,
      isOperational: false,
      supersededAliases: [],
      reason: check.reason || "invalid_canonical_fact",
    };
  }

  const canonKey = isOperatorFactKey
    ? canonicalizeFactKey(check.normalizedKey || rawKey)
    : check.normalizedKey || rawKey;

  let cleanVal = check.ok ? check.normalizedValue : rawValueStr.trim();
  if (isHumanProfileKey(canonKey) && check.ok) {
    const stripped = stripTemporalAndFillerFromFactValue(cleanVal);
    if (stripped.length >= 2) cleanVal = stripped;
    // Reject schedule/task phrases masquerading as profile scalars (except coursework)
    if (canonKey !== "operator_courses" && isScheduleOrTaskPhrase(cleanVal)) {
      return {
        ok: false,
        normalizedKey: rawKey,
        canonicalKey: canonKey,
        normalizedValue: "",
        category,
        isOperational: false,
        supersededAliases: [],
        reason: "schedule_phrase_not_profile",
      };
    }
    if (canonKey === "operator_dob" && !/^\d{4}-\d{2}-\d{2}$/.test(cleanVal)) {
      return {
        ok: false,
        normalizedKey: rawKey,
        canonicalKey: canonKey,
        normalizedValue: "",
        category,
        isOperational: false,
        supersededAliases: [],
        reason: "invalid_dob_format",
      };
    }
  }

  const targetKey = isOperatorFactKey ? canonKey : rawKey;
  const aliases = (FACT_ALIAS_GROUPS[canonKey] || []).filter((a) => a !== targetKey);

  return {
    ok: true,
    normalizedKey: targetKey,
    canonicalKey: canonKey,
    normalizedValue: cleanVal,
    category,
    isOperational: false,
    ...(allowShortCounter ? { isShortCounter: true } : {}),
    supersededAliases: aliases,
  };
}

export interface CanonicalUserProfileSnapshot {
  fields: Partial<Record<HumanProfileScalarKey, string>>;
  customFacts: Array<{ key: string; label: string; value: string }>;
  projects: string[];
  appSettingsFlags: string[];
  quarantinedCount: number;
  deduplicatedCount: number;
}

/**
 * Formats a build/project metadata object into a clean human-readable summary string.
 */
function formatCanonicalBuildEntry(p: {
  project_name?: string;
  filename?: string;
  dimensions?: string;
  design_dimensions?: Record<string, unknown>;
  normalized_dimensions_m?: Record<string, unknown>;
}): string {
  const name = (p.project_name || p.filename || "").trim();
  if (
    !name ||
    /^(?:1\.|build\s+a|what\s+is|who\s+am|fix\s+my|repair\s+my|explain|how\s+to|i\s+don'?t|start\s+from)/i.test(
      name
    )
  ) {
    return "";
  }
  let dims = typeof p.dimensions === "string" ? p.dimensions.trim() : "";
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
    } else if (dims) {
      if (/\b(?:width|depth|height|radius|diameter)\b/i.test(dims) || /\s+x\s+/i.test(dims)) {
        dims = dims
          .replace(/\b(width|height|depth|radius|diameter)\s+\1\b/gi, "$1")
          .replace(/\s+/g, " ")
          .trim();
      } else {
        dims = `width ${dims} x depth ${dims} x height ${dims}`;
      }
    } else {
      dims = `width 0.45m x depth 0.45m x height 0.85m`;
    }
  }

  dims = dims
    .replace(/\b(width|height|depth|radius|diameter)\s+\1\b/gi, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const fileStr = p.filename ? ` — \`${p.filename}\`` : "";
  return `**${name}** (${dims})${fileStr}`;
}

/**
 * Single authoritative builder for the canonical operator profile snapshot across all recall paths,
 * UI profile endpoints, and multi-face specialists. Excludes operational/pending/items/debug rows
 * and separates builds/projects into their own array.
 */
export function buildCanonicalUserProfile(input: {
  profileRow?: {
    display_name?: string;
    home_city?: string;
    gender?: string;
    dob?: string | null;
    phone?: string;
    email?: string;
    health_notes?: string;
    preferences?: Record<string, unknown>;
    updated_at?: string;
  } | null;
  coreMemories?: Array<{ key: string; value: string; updated_at?: string }>;
  storeMemories?: Array<{ key: string; value: string; category?: string; updated_at?: string }>;
  appSettings?: {
    whiteVision?: boolean;
    earpodsMode?: boolean;
    performanceMode?: boolean;
    projectionStyle?: string;
  } | null;
}): CanonicalUserProfileSnapshot {
  const candidates: Array<{ key: string; value: string; category?: string; updated_at?: string }> = [];
  const profileRow = input.profileRow;
  const profileRowIso = profileRow?.updated_at
    ? new Date(parseCanonicalTimestampMs(profileRow.updated_at)).toISOString()
    : new Date(0).toISOString();

  if (profileRow?.display_name) {
    candidates.push({ key: "operator_name", value: profileRow.display_name, category: "profile", updated_at: profileRowIso });
  }
  if (profileRow?.home_city) {
    candidates.push({ key: "home_city", value: profileRow.home_city, category: "profile", updated_at: profileRowIso });
  }
  const rowPhone =
    profileRow?.phone ||
    (typeof profileRow?.preferences?.phone === "string" ? profileRow.preferences.phone : "");
  if (rowPhone) {
    candidates.push({ key: "operator_phone", value: rowPhone, category: "profile", updated_at: profileRowIso });
  }
  const rowEmail =
    profileRow?.email ||
    (typeof profileRow?.preferences?.email === "string" ? profileRow.preferences.email : "");
  if (rowEmail) {
    candidates.push({ key: "operator_email", value: rowEmail, category: "profile", updated_at: profileRowIso });
  }
  if (profileRow?.gender) {
    candidates.push({ key: "operator_gender", value: profileRow.gender, category: "profile", updated_at: profileRowIso });
  }
  if (profileRow?.dob) {
    candidates.push({ key: "operator_dob", value: profileRow.dob, category: "profile", updated_at: profileRowIso });
  }
  if (profileRow?.health_notes) {
    candidates.push({ key: "operator_health_notes", value: profileRow.health_notes, category: "profile", updated_at: profileRowIso });
  }
  const prefs = profileRow?.preferences;
  if (prefs && typeof prefs === "object") {
    const prefMappings: Array<[string, string]> = [
      ["goal", "goal"],
      ["favorite_food", "favorite_food"],
      ["likes", "operator_likes"],
      ["operator_likes", "operator_likes"],
      ["dislikes", "operator_dislikes"],
      ["operator_dislikes", "operator_dislikes"],
      ["communication_style", "communication_style"],
      ["preference", "operator_preference"],
      ["operator_preference", "operator_preference"],
    ];
    for (const [srcKey, canonPrefKey] of prefMappings) {
      const rawVal = prefs[srcKey];
      if (typeof rawVal === "string" && rawVal.trim()) {
        candidates.push({ key: canonPrefKey, value: rawVal.trim(), category: "profile", updated_at: profileRowIso });
      }
    }
  }

  for (const cm of input.coreMemories || []) {
    if (cm && cm.key && cm.value) {
      candidates.push({ key: cm.key, value: cm.value, category: "core_self", updated_at: cm.updated_at });
    }
  }
  for (const m of input.storeMemories || []) {
    if (m && m.key && m.value !== undefined) {
      candidates.push({ key: m.key, value: m.value, category: m.category, updated_at: m.updated_at });
    }
  }

  const gated = gateProfileMemoriesReadTime(candidates);
  const fields: Partial<Record<HumanProfileScalarKey, string>> = {};
  for (const item of gated.profile) {
    const ck = canonicalizeFactKey(item.key) as HumanProfileScalarKey;
    if (HUMAN_PROFILE_ALLOWLIST.has(ck) && item.value?.trim()) {
      fields[ck] = item.value.trim();
    }
  }

  const customFacts: Array<{ key: string; label: string; value: string }> = [];
  const seenCustomVals = new Set<string>();
  for (const item of gated.customFacts) {
    const v = item.value?.trim();
    if (!v) continue;
    const vl = v.toLowerCase();
    if (seenCustomVals.has(vl)) continue;
    seenCustomVals.add(vl);
    customFacts.push({
      key: item.key,
      label: item.key.replace(/^(?:user_fact_|my_)/, "").replace(/_/g, " "),
      value: v,
    });
  }

  // Strictly separate project/build history from human profile scalars
  const getOp = (k: string) =>
    gated.operational.find((m) => m.key.toLowerCase() === k.toLowerCase())?.value?.trim() || "";
  const seenBuildTypes = new Map<string, string>();
  const consumeBuild = (p: {
    project_name?: string;
    filename?: string;
    dimensions?: string;
    design_dimensions?: Record<string, unknown>;
    normalized_dimensions_m?: Record<string, unknown>;
  }) => {
    const formatted = formatCanonicalBuildEntry(p);
    if (!formatted) return;
    const name = (p.project_name || p.filename || "").toLowerCase();
    const baseKey = name.includes("chair")
      ? "chair"
      : name.includes("drone")
        ? "drone"
        : name.includes("house")
          ? "house"
          : name.includes("table")
            ? "table"
            : name;
    seenBuildTypes.set(baseKey, formatted);
  };
  for (const rawKey of ["barf_project_history", "barf_last_project"] as const) {
    const raw = getOp(rawKey);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const p of parsed) if (p && typeof p === "object") consumeBuild(p);
      } else if (parsed && typeof parsed === "object") {
        consumeBuild(parsed);
      }
    } catch {
      // ignore non-JSON operational note
    }
  }

  const appSettingsFlags: string[] = [];
  if (input.appSettings) {
    const s = input.appSettings;
    if (typeof s.whiteVision === "boolean") appSettingsFlags.push(`White Vision: ${s.whiteVision ? "on" : "off"}`);
    if (typeof s.earpodsMode === "boolean") appSettingsFlags.push(`EarPods Mode: ${s.earpodsMode ? "on" : "off"}`);
    if (typeof s.performanceMode === "boolean") appSettingsFlags.push(`Low-Power Mode: ${s.performanceMode ? "on" : "off"}`);
    if (s.projectionStyle) appSettingsFlags.push(`Projection: ${s.projectionStyle}`);
  }

  return {
    fields,
    customFacts,
    projects: Array.from(seenBuildTypes.values()),
    appSettingsFlags,
    quarantinedCount: gated.quarantined.length,
    deduplicatedCount: gated.deduplicatedCount,
  };
}

/**
 * Single authoritative deterministic text renderer for canonical profile snapshots.
 */
export function renderCanonicalProfileSummary(
  snapshot: CanonicalUserProfileSnapshot,
  options?: {
    askName?: boolean;
    askCourse?: boolean;
    askBuild?: boolean;
    askPrefs?: boolean;
    includeAppSettings?: boolean;
    topics?: string[];
  }
): string {
  const f = snapshot.fields;
  const topics = Array.isArray(options?.topics) && options!.topics!.length > 0 && !options!.topics!.includes("all")
    ? new Set(options!.topics!)
    : null;

  if (topics) {
    const subLines: string[] = [];
    if (topics.has("operator_name") && f.operator_name) subLines.push(`- **Name:** ${f.operator_name}`);
    if (topics.has("home_city") && f.home_city) subLines.push(`- **Location:** ${f.home_city}`);
    if (topics.has("operator_phone") && f.operator_phone) subLines.push(`- **Phone:** ${f.operator_phone}`);
    if (topics.has("operator_email") && f.operator_email) subLines.push(`- **Email:** ${f.operator_email}`);
    if (topics.has("favorite_food") && f.favorite_food) subLines.push(`- **Favorite Food:** ${f.favorite_food}`);
    if (topics.has("goal") && f.goal) subLines.push(`- **Goal:** ${f.goal}`);
    if (topics.has("operator_likes") && f.operator_likes) subLines.push(`- **Likes:** ${f.operator_likes}`);
    if (topics.has("operator_dislikes") && f.operator_dislikes) subLines.push(`- **Dislikes:** ${f.operator_dislikes}`);
    if (topics.has("courses")) {
      if (f.operator_school) subLines.push(`- **School:** ${f.operator_school}`);
      if (f.operator_courses) subLines.push(`- **Courses:** ${f.operator_courses}`);
    }
    if (topics.has("settings")) {
      if (f.operator_preference) subLines.push(`- **Preferences / Style:** ${f.operator_preference}`);
      if (snapshot.appSettingsFlags.length > 0) {
        subLines.push(`- **App Settings:** ${snapshot.appSettingsFlags.join(", ")}`);
      }
    }
    return subLines.length > 0 ? `Here is what I remember from your saved profile:\n${subLines.join("\n")}` : "";
  }

  const onlyCourseAsked =
    options?.askCourse && !options?.askName && !options?.askBuild && !options?.askPrefs && Boolean(f.operator_courses);
  if (
    onlyCourseAsked &&
    !f.operator_likes &&
    !f.operator_preference &&
    !f.operator_school &&
    !f.favorite_food &&
    !f.goal &&
    snapshot.projects.length === 0 &&
    snapshot.customFacts.length === 0
  ) {
    return `You're taking **${f.operator_courses}**.`;
  }

  const parts: string[] = [];
  if (f.operator_name) parts.push(`**Name:** ${f.operator_name}`);
  if (f.operator_phone) parts.push(`**Phone:** ${f.operator_phone}`);
  if (f.operator_email) parts.push(`**Email:** ${f.operator_email}`);
  if (f.operator_gender) parts.push(`**Gender:** ${f.operator_gender}`);
  if (f.operator_dob) parts.push(`**Date of Birth:** ${f.operator_dob}`);
  if (f.operator_school) parts.push(`**School:** ${f.operator_school}`);
  if (f.home_city) parts.push(`**Location:** ${f.home_city}`);
  if (f.favorite_food) parts.push(`**Favorite Food:** ${f.favorite_food}`);
  if (f.goal) parts.push(`**Goal:** ${f.goal}`);
  if (f.operator_preference) parts.push(`**Preferences / Style:** ${f.operator_preference}`);
  if (f.operator_likes) parts.push(`**Likes:** ${f.operator_likes}`);
  if (f.operator_dislikes) parts.push(`**Dislikes:** ${f.operator_dislikes}`);
  if (f.operator_courses) parts.push(`**Courses:** ${f.operator_courses}`);
  if (snapshot.customFacts.length > 0) {
    for (const fact of snapshot.customFacts) {
      const label = fact.label
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
      parts.push(`**${label || "Fact"}:** ${fact.value}`);
    }
  }
  if (options?.includeAppSettings && snapshot.appSettingsFlags.length > 0) {
    parts.push(`**App Settings:** ${snapshot.appSettingsFlags.join(", ")}`);
  }

  const sections: string[] = [];
  if (parts.length > 0) {
    sections.push(`Here is what I remember from your saved profile:\n- ${parts.join("\n- ")}`);
  }
  if (snapshot.projects.length > 0) {
    sections.push(`**Projects & Builds:**\n- ${snapshot.projects.join("\n- ")}`);
  }
  return sections.join("\n\n");
}

// =========================================================================
// SCOPED PENDING STATE, EXPIRY & MESSAGE DRAFT LIFECYCLE
// =========================================================================

export const PENDING_SCOPED_TTL_MS = 10 * 60 * 1000;

export interface ScopedPendingMessageDraft {
  recipient?: string;
  channel: "whatsapp" | "email" | "sms" | "message";
  body?: string;
  handoffUrl?: string;
  missing: Array<"recipient" | "body">;
  createdAtMs: number;
  faceId?: string;
}

export function isScopedPendingFresh(
  timestampIsoOrMs?: string | number | null,
  ttlMs = PENDING_SCOPED_TTL_MS,
  nowMs = Date.now()
): boolean {
  if (timestampIsoOrMs === null || timestampIsoOrMs === undefined || timestampIsoOrMs === "") {
    return false;
  }
  const ms =
    typeof timestampIsoOrMs === "number"
      ? timestampIsoOrMs
      : Date.parse(String(timestampIsoOrMs));
  if (!Number.isFinite(ms)) return false;
  const age = nowMs - ms;
  return age >= 0 && age <= ttlMs;
}

export function isExplicitPendingCancel(userMessage: string): boolean {
  const s = String(userMessage || "").trim().replace(/^@[a-z0-9_.-]+\s+/i, "");
  return /^(?:cancel|never\s*mind|nevermind|forget\s+it|drop\s+it|skip|don'?t\s+(?:send|do|update)|no\s+thanks|abort)(?:[,\s]+(?:cancel|never\s*mind|nevermind|forget|drop|skip|abort|please))?(?:\s+(?:it|that|this|the\s+(?:draft|message|update|build|action)))?[.!?\s]*$/i.test(
    s
  );
}

export function isExplicitMessageSendConfirmation(userMessage: string): boolean {
  const s = String(userMessage || "").trim();
  if (!s || s.length > 90) return false;
  return /^(?:@[a-z0-9_.-]+\s+)?(?:yes(?:[,:]?\s+(?:send(?:\s+it)?|go\s+ahead|confirm|please|do\s+it))?|yep(?:[,:]?\s+(?:send(?:\s+it)?|please))?|yeah(?:[,:]?\s+(?:send(?:\s+it)?|go\s+ahead|please))?|confirm(?:[,:]?\s+(?:send(?:\s+it)?|please))?|confirmed|send\s+(?:it|now|that|the\s+(?:message|whatsapp|email|sms))|go\s+ahead(?:\s+and\s+send)?|proceed|ok(?:ay)?(?:[,:]?\s+(?:send(?:\s+it)?|go\s+ahead|confirm))?|open\s+(?:the\s+)?(?:draft|handoff|link))[.!?\s]*$/i.test(
    s
  );
}

export function didUserSwitchTopicAwayFromPending(
  userMessage: string,
  pendingKind: "correction" | "3d_build" | "message_draft" | "hardware_action"
): boolean {
  const low = String(userMessage || "").trim().toLowerCase();
  if (!low) return false;
  // Unrelated clear tool/domain queries (including locale time/profile recall) supersede an open clarification/draft
  if (
    isLocaleTimeOrDateQuery(userMessage) ||
    classifySelfReferenceQuery(userMessage).matched ||
    /^(?:@[a-z0-9_.-]+\s+)?(?:what(?:'s|\s+is)\s+(?:the\s+)?(?:time|weather|date|news)|check\s+(?:weather|news|tasks?|reminders?|battery|telemetry)|list\s+(?:tasks?|reminders?|memories)|who\s+(?:created|built|made)\s+you|help|emergency|112)\b/i.test(
      low
    )
  ) {
    return true;
  }
  const isSelfDecl = isSelfProfileOrContactDeclaration(userMessage);
  if (pendingKind === "correction") {
    return /\b(?:build\s+(?:a|an|me)|3d|cad|send\s+(?:whatsapp|email|sms)|turn\s+(?:on|off))\b/i.test(low);
  }
  if (pendingKind === "3d_build") {
    return (
      isSelfDecl ||
      /\b(?:send\s+(?:whatsapp|email|sms)|my\s+name\s+is|i\s+live\s+in|turn\s+(?:on|off))\b/i.test(low)
    );
  }
  if (pendingKind === "message_draft") {
    return (
      isSelfDecl ||
      /\b(?:build\s+(?:a|an|me)|3d|cad|my\s+name\s+is|i\s+live\s+in|turn\s+(?:on|off)|weather|news|plan\s+(?:my|the)\s+day|morning\s+briefing|tasks?|reminders?|timers?|audit|red[- ]?team|snapshot|diagnose|calculate|compute|convert|find\s+weakness|break\s+in|hack|search\s+(?:for|the\s+web))\b/i.test(
        low
      )
    );
  }
  if (pendingKind === "hardware_action") {
    return isSelfDecl || /\b(?:build\s+(?:a|an|me)|3d|cad|send\s+(?:whatsapp|email|sms)|weather|news)\b/i.test(low);
  }
  return false;
}

export function isFullProfilePhrasing(text: string): boolean {
  const s = String(text || "")
    .trim()
    .replace(/^@[a-z0-9_.-]+[:,]?\s*/i, "")
    .replace(/[.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return false;
  return /^(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+)?(?:show|display|get|give|read(?:\s+back)?|list|tell(?:\s+me)?|view|check|recall|summarize|print|dump|share|pull\s+up|fetch|open)\s+(?:me\s+)?(?:(?:my|the)\s+(?:full\s+|complete\s+|entire\s+|saved\s+|stored\s+|canonical\s+|current\s+|user\s+|owner\s+|personal\s+)*(?:profile|details|info|information|account(?:\s+details|\s+info)?|saved\s+details|user\s+profile|facts|memories|record|data)|everything\s+(?:you\s+)?(?:know|remember|have|saved|stored)\s+(?:about|on|for)\s+me|all\s+(?:my\s+|saved\s+|stored\s+)*(?:profile|details|info|information|facts|memories|data)(?:\s+about\s+me)?|about\s+me|who\s+i\s+am)$/i.test(s)
    || /^(?:what(?:'s|\s+is|\s+are)\s+(?:in\s+)?(?:my\s+)?(?:full\s+|complete\s+|entire\s+|saved\s+|stored\s+|canonical\s+|current\s+|user\s+|owner\s+|personal\s+)*(?:profile|details|info|information|account(?:\s+details|\s+info)?|saved\s+details|user\s+profile)|what\s+(?:profile|info|information|details|data|facts|memories)\s+(?:do\s+you\s+|have\s+you\s+)(?:know|remember|have|hold|store|saved|stored|kept)\s+(?:about|on|for)\s+me|what\s+do\s+you\s+(?:know|remember|have|hold|store|keep)\s+(?:about|on|for)\s+me|tell\s+me\s+(?:everything\s+)?about\s+(?:myself|me)|my\s+(?:full\s+|complete\s+|entire\s+|saved\s+|stored\s+)*profile(?:\s+summary|\s+view)?|profile(?:\s+summary|\s+view)?|who\s+am\s+i|recall\s+(?:all|everything|my\s+profile)|all\s+(?:saved|stored)\s+(?:info|information|details|facts|memories)\s+(?:about|on|for)\s+me)$/i.test(s);
}

export function validateStructuredMarkdown(markdown: string): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  const raw = String(markdown || "");
  if (!raw.trim()) {
    return { ok: false, issues: ["empty_content"] };
  }
  const lines = raw.split(/\r?\n/);
  let bulletCount = 0;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (/^\|.*\|$/.test(trimmed) || /^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) {
      issues.push(`table_syntax_line_${i + 1}`);
      continue;
    }
    if (/^(?:[-*_]{3,}|={3,})$/.test(trimmed)) {
      issues.push(`stray_separator_line_${i + 1}`);
      continue;
    }
    if (/^[-*]\s*$/.test(trimmed)) {
      issues.push(`empty_bullet_line_${i + 1}`);
      continue;
    }
    if (/^[-*]\s+/.test(trimmed)) {
      bulletCount += 1;
      const body = trimmed.replace(/^[-*]\s+/, "");
      const boldMatch = body.match(/^\*\*([^*:]+)(?::\*\*|\*\*:)\s*(.*)$/);
      if (!boldMatch) {
        issues.push(`missing_bold_label_line_${i + 1}`);
      } else if (!boldMatch[2].trim()) {
        issues.push(`empty_value_line_${i + 1}`);
      }
      continue;
    }
    issues.push(`non_bullet_line_${i + 1}`);
  }
  if (bulletCount === 0) {
    issues.push("no_bullets");
  }
  return { ok: issues.length === 0, issues };
}





