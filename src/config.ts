import "dotenv/config";

export function isValidSecretKey(val: string | undefined): boolean {
  const trimmed = (val || "").trim();
  if (!trimmed || trimmed.length < 10) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.includes("your_") ||
    lower.includes("_here") ||
    lower.includes("placeholder") ||
    lower.startsWith("my_") ||
    lower === "changeme" ||
    lower === "none" ||
    lower === "undefined"
  ) {
    return false;
  }
  return true;
}

export const MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-safeguard-20b",
] as const;

export const GROQ_LITE_FALLBACK_MODELS = [
  "llama-3.1-8b-instant",
  "openai/gpt-oss-20b",
  "qwen/qwen3.8-27b",
] as const;

export const GROQ_VISION_MODEL = "qwen/qwen3.8-27b";
export const GROQ_WHISPER_MODELS = [
  "whisper-large-v3-turbo",
  "whisper-large-v3",
] as const;
export const GROQ_GUARD_MODELS = [
  "meta-llama/llama-prompt-guard-2-86m",
  "openai/gpt-oss-safeguard-20b",
] as const;
export const GEMINI_FLASH_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
] as const;
export const OPENROUTER_FREE_MODELS = [
  "openrouter/free",
  "meta-llama/llama-3.3-70b-instruct:free",
  "mistralai/mistral-small-3.1-24b-instruct:free",
  "google/gemma-3-27b-it:free",
  "qwen/qwen3-coder:free",
] as const;
export const OPENROUTER_VISION_FREE_MODELS = [
  "openrouter/free",
  "google/gemma-3-27b-it:free",
] as const;

export const PROVIDER_DEFAULTS = {
  GROQ_BASE_URL: "https://api.groq.com/openai/v1",
  GROQ_MODEL: MODELS[0],
  GROQ_VISION_MODEL,
  GROQ_WHISPER_MODEL: GROQ_WHISPER_MODELS[0],
  OPENROUTER_BASE_URL: "https://openrouter.ai/api/v1",
  OPENROUTER_MODEL: OPENROUTER_FREE_MODELS[0],
  OPENROUTER_VISION_MODEL: OPENROUTER_VISION_FREE_MODELS[0],
  GEMINI_MODEL: GEMINI_FLASH_MODELS[0],
  MISTRAL_BASE_URL: "https://api.mistral.ai/v1",
  MISTRAL_MODEL: "mistral-small-latest",
  CEREBRAS_BASE_URL: "https://api.cerebras.ai/v1",
  CEREBRAS_MODEL: "gpt-oss-120b",
  NEBIUS_BASE_URL: "https://api.tokenfactory.nebius.com/v1/",
  NEBIUS_MODEL: "nvidia/Nemotron-3_5-Lightning",
  QLOO_BASE_URL: "https://hackathon.api.qloo.com",
} as const;

function envOverride(key: string, fallback: string): string {
  const val = (process.env[key] || "").trim();
  return val || fallback;
}

export type GroqModelName = (typeof MODELS)[number];

export const Config = {
  get GROQ_API_KEY(): string {
    return (process.env.GROQ_API_KEY || "").trim();
  },
  get GROQ_BASE_URL(): string {
    return envOverride("GROQ_BASE_URL", PROVIDER_DEFAULTS.GROQ_BASE_URL);
  },
  get GROQ_MODEL(): string {
    return envOverride("GROQ_MODEL", PROVIDER_DEFAULTS.GROQ_MODEL);
  },
  get GROQ_MODELS(): readonly string[] {
    return MODELS;
  },
  get GROQ_VISION_MODEL(): string {
    return envOverride("GROQ_VISION_MODEL", PROVIDER_DEFAULTS.GROQ_VISION_MODEL);
  },
  get GROQ_WHISPER_MODELS(): readonly string[] {
    return GROQ_WHISPER_MODELS;
  },
  get GROQ_GUARD_MODELS(): readonly string[] {
    return GROQ_GUARD_MODELS;
  },
  get MISTRAL_API_KEY(): string {
    return (process.env.MISTRAL_API_KEY || "").trim();
  },
  get MISTRAL_BASE_URL(): string {
    return envOverride("MISTRAL_BASE_URL", PROVIDER_DEFAULTS.MISTRAL_BASE_URL);
  },
  get MISTRAL_MODEL(): string {
    return envOverride("MISTRAL_MODEL", PROVIDER_DEFAULTS.MISTRAL_MODEL);
  },
  get CEREBRAS_API_KEY(): string {
    return (process.env.CEREBRAS_API_KEY || "").trim();
  },
  get CEREBRAS_BASE_URL(): string {
    return envOverride("CEREBRAS_BASE_URL", PROVIDER_DEFAULTS.CEREBRAS_BASE_URL);
  },
  get CEREBRAS_MODEL(): string {
    return envOverride("CEREBRAS_MODEL", PROVIDER_DEFAULTS.CEREBRAS_MODEL);
  },
  get OPENROUTER_API_KEY(): string {
    return (process.env.OPENROUTER_API_KEY || "").trim();
  },
  get OPENROUTER_BASE_URL(): string {
    return envOverride("OPENROUTER_BASE_URL", PROVIDER_DEFAULTS.OPENROUTER_BASE_URL);
  },
  get OPENROUTER_MODEL(): string {
    const val = envOverride("OPENROUTER_MODEL", PROVIDER_DEFAULTS.OPENROUTER_MODEL);
    return val === "openrouter/free" || val.endsWith(":free")
      ? val
      : PROVIDER_DEFAULTS.OPENROUTER_MODEL;
  },
  get OPENROUTER_FREE_MODELS(): readonly string[] {
    return OPENROUTER_FREE_MODELS;
  },
  get OPENROUTER_VISION_MODEL(): string {
    const val = envOverride("OPENROUTER_VISION_MODEL", PROVIDER_DEFAULTS.OPENROUTER_VISION_MODEL);
    return val === "openrouter/free" || val.endsWith(":free")
      ? val
      : PROVIDER_DEFAULTS.OPENROUTER_VISION_MODEL;
  },
  get OPENROUTER_VISION_FREE_MODELS(): readonly string[] {
    return OPENROUTER_VISION_FREE_MODELS;
  },
  get NEBIUS_API_KEY(): string {
    return (process.env.NEBIUS_API_KEY || "").trim();
  },
  get NEBIUS_BASE_URL(): string {
    return envOverride("NEBIUS_BASE_URL", PROVIDER_DEFAULTS.NEBIUS_BASE_URL);
  },
  get NEBIUS_MODEL(): string {
    return envOverride("NEBIUS_MODEL", PROVIDER_DEFAULTS.NEBIUS_MODEL);
  },
  get GEMINI_API_KEY(): string {
    return (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  },
  get GEMINI_MODEL(): string {
    const configured = (process.env.GEMINI_MODEL || "").trim();
    const deprecated = new Set([
      "gemini-1.5-flash",
      "gemini-1.5-pro",
      "gemini-pro",
      "gemini-2.0-flash",
      "gemini-2.0-pro",
      "gemini-2.0-flash-thinking",
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
      "gemini-3.5-flash",
      "gemini-3.6-flash",
      "gemini-3.7-flash",
      "gemini-3.8-flash",
    ]);
    if (configured && !deprecated.has(configured.toLowerCase())) {
      return configured;
    }
    return PROVIDER_DEFAULTS.GEMINI_MODEL;
  },
  get GEMINI_FLASH_MODELS(): readonly string[] {
    return GEMINI_FLASH_MODELS;
  },
  get QLOO_API_KEY(): string {
    return (process.env.QLOO_API_KEY || "").trim();
  },
  get QLOO_BASE_URL(): string {
    return envOverride("QLOO_BASE_URL", PROVIDER_DEFAULTS.QLOO_BASE_URL);
  },
  get MODEL_PROVIDER(): string {
    const explicit = (process.env.MODEL_PROVIDER || "").trim().toLowerCase();
    if (
      process.env.FORCE_MOCK === "true" ||
      explicit === "force_mock"
    ) {
      return "mock";
    }
    const hasAnyCloudKey =
      isValidSecretKey(this.GROQ_API_KEY) ||
      isValidSecretKey(this.MISTRAL_API_KEY) ||
      isValidSecretKey(this.CEREBRAS_API_KEY) ||
      isValidSecretKey(this.OPENROUTER_API_KEY) ||
      isValidSecretKey(this.GEMINI_API_KEY) ||
      isValidSecretKey(this.NEBIUS_API_KEY);
    if (explicit === "mock") {
      return hasAnyCloudKey ? "auto" : "mock";
    }
    const validModes = new Set([
      "auto",
      "groq",
      "mistral",
      "cerebras",
      "openrouter",
      "gemini",
      "nebius",
    ]);
    if (validModes.has(explicit)) {
      return explicit;
    }
    return "auto";
  },
};

export function getActiveOptionalProviders(): string[] {
  const active: string[] = [];
  if (isValidSecretKey(Config.OPENROUTER_API_KEY)) active.push("openrouter");
  if (isValidSecretKey(Config.GEMINI_API_KEY)) active.push("gemini");
  if (isValidSecretKey(Config.MISTRAL_API_KEY)) active.push("mistral");
  if (isValidSecretKey(Config.CEREBRAS_API_KEY)) active.push("cerebras");
  if (isValidSecretKey(Config.NEBIUS_API_KEY)) active.push("nebius");
  if (isValidSecretKey(Config.QLOO_API_KEY)) active.push("qloo");
  return active;
}
