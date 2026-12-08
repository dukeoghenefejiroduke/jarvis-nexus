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
] as const;

export type GroqModelName = (typeof MODELS)[number];

export const Config = {
  get GROQ_API_KEY(): string {
    return process.env.GROQ_API_KEY || "";
  },
  get GROQ_BASE_URL(): string {
    return process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1";
  },
  get GROQ_MODEL(): string {
    return process.env.GROQ_MODEL || MODELS[0];
  },
  get GROQ_MODELS(): readonly string[] {
    return MODELS;
  },
  get MISTRAL_API_KEY(): string {
    return process.env.MISTRAL_API_KEY || "";
  },
  get MISTRAL_BASE_URL(): string {
    return process.env.MISTRAL_BASE_URL || "https://api.mistral.ai/v1";
  },
  get MISTRAL_MODEL(): string {
    return process.env.MISTRAL_MODEL || "mistral-small-latest";
  },
  get CEREBRAS_API_KEY(): string {
    return process.env.CEREBRAS_API_KEY || "";
  },
  get CEREBRAS_BASE_URL(): string {
    return process.env.CEREBRAS_BASE_URL || "https://api.cerebras.ai/v1";
  },
  get CEREBRAS_MODEL(): string {
    return process.env.CEREBRAS_MODEL || "gpt-oss-120b";
  },
  get OPENROUTER_API_KEY(): string {
    return process.env.OPENROUTER_API_KEY || "";
  },
  get OPENROUTER_BASE_URL(): string {
    return process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1";
  },
  get OPENROUTER_MODEL(): string {
    return (
      process.env.OPENROUTER_MODEL ||
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free"
    );
  },
  get OPENROUTER_VISION_MODEL(): string {
    return (
      process.env.OPENROUTER_VISION_MODEL ||
      "nvidia/nemotron-3.5-super-vl:free"
    );
  },
  get NEBIUS_API_KEY(): string {
    return process.env.NEBIUS_API_KEY || "";
  },
  get NEBIUS_BASE_URL(): string {
    return (
      process.env.NEBIUS_BASE_URL || "https://api.tokenfactory.nebius.com/v1/"
    );
  },
  get NEBIUS_MODEL(): string {
    return process.env.NEBIUS_MODEL || "nvidia/Nemotron-3_5-Lightning";
  },
  get GEMINI_API_KEY(): string {
    return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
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
    ]);
    if (configured && !deprecated.has(configured.toLowerCase())) {
      return configured;
    }
    return "gemini-4-hydrogen";
  },
  get QLOO_API_KEY(): string {
    return process.env.QLOO_API_KEY || "";
  },
  get QLOO_BASE_URL(): string {
    return process.env.QLOO_BASE_URL || "https://hackathon.api.qloo.com";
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
