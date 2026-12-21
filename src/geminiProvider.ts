import { GoogleGenAI, type FunctionDeclaration } from "@google/genai";
import { Config, GEMINI_FLASH_MODELS, isValidSecretKey } from "./config.js";
import type {
  BaseModelProvider,
  ChatMessage,
  ModelResponse,
  ToolCall,
  ToolDefinition,
} from "./models.js";

export interface ImageAttachment {
  mimeType: string;
  base64Data: string;
  label?: string;
}

export function parseDataUrlImage(dataUrl: string): ImageAttachment | null {
  if (!dataUrl || typeof dataUrl !== "string") return null;
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], base64Data: match[2] };
  }
  if (/^[A-Za-z0-9+/=]{16,}$/.test(dataUrl.trim())) {
    return { mimeType: "image/png", base64Data: dataUrl.trim() };
  }
  return null;
}

export class GeminiProvider implements BaseModelProvider {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly models: string[];
  private readonly modelCooldowns = new Map<string, number>();
  private readonly clientOverride?: {
    models: {
      generateContent: (params: Record<string, unknown>) => Promise<{
        text?: string;
        functionCalls?: Array<{
          id?: string;
          name?: string;
          args?: Record<string, unknown>;
        }>;
      }>;
    };
  };

  constructor(options?: {
    apiKey?: string;
    model?: string;
    models?: string[];
    client?: {
      models: {
        generateContent: (params: Record<string, unknown>) => Promise<{
          text?: string;
          functionCalls?: Array<{
            id?: string;
            name?: string;
            args?: Record<string, unknown>;
          }>;
        }>;
      };
    };
  }) {
    this.apiKey = options?.apiKey ?? Config.GEMINI_API_KEY;
    this.model = options?.model ?? Config.GEMINI_MODEL;
    if (options?.models && options.models.length > 0) {
      this.models = [...options.models];
    } else if (options?.model) {
      this.models = [
        options.model,
        ...GEMINI_FLASH_MODELS.filter((m) => m !== options.model),
      ];
    } else {
      this.models = [
        this.model,
        ...GEMINI_FLASH_MODELS.filter((m) => m !== this.model),
      ];
    }
    this.clientOverride = options?.client;
  }

  isConfigured(): boolean {
    return isValidSecretKey(this.apiKey);
  }

  getModels(): string[] {
    return [...this.models];
  }

  getRemainingCooldownSeconds(): number {
    const now = Date.now();
    let minRem = 0;
    for (const m of this.models) {
      const until = this.modelCooldowns.get(m) ?? 0;
      if (until > now) {
        const sec = Math.ceil((until - now) / 1000);
        if (minRem === 0 || sec < minRem) minRem = sec;
      }
    }
    return minRem;
  }

  async generate(
    messages: ChatMessage[],
    systemPrompt: string,
    tools?: ToolDefinition[]
  ): Promise<ModelResponse> {
    if (!this.isConfigured() && !this.clientOverride) {
      throw new Error("GEMINI_API_KEY is missing or unconfigured.");
    }

    const ai =
      this.clientOverride ??
      new GoogleGenAI({
        apiKey: this.apiKey,
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build",
          },
        },
      });

    type GeminiPart =
      | { text: string }
      | { inlineData: { mimeType: string; data: string } };
    type GeminiContent = { role: "user" | "model"; parts: GeminiPart[] };
    const contents: GeminiContent[] = [];
    const pushTurn = (role: "user" | "model", turnParts: GeminiPart[]) => {
      if (turnParts.length === 0) return;
      const last = contents[contents.length - 1];
      if (last && last.role === role) {
        last.parts.push(...turnParts);
      } else {
        contents.push({ role, parts: [...turnParts] });
      }
    };

    for (const msg of messages) {
      if (msg.role === "tool") {
        pushTurn("user", [{ text: `[Tool Result - ${msg.name || "tool"}]: ${msg.content}` }]);
      } else if (msg.role === "assistant" && msg.content) {
        pushTurn("model", [{ text: msg.content }]);
      } else if (msg.role === "user") {
        const userParts: GeminiPart[] = [];
        if (msg.images && msg.images.length > 0) {
          for (const img of msg.images) {
            if (img.label) {
              userParts.push({ text: `[Visual Frame: ${img.label}]` });
            }
            userParts.push({
              inlineData: {
                mimeType: img.mimeType,
                data: img.base64Data,
              },
            });
          }
        }
        if (msg.content) {
          userParts.push({ text: msg.content });
        }
        pushTurn("user", userParts);
      }
    }

    if (contents.length === 0) {
      contents.push({ role: "user", parts: [{ text: "Hello" }] });
    }
    if (contents[0].role !== "user") {
      contents.unshift({ role: "user", parts: [{ text: "Continue." }] });
    }

    const hasTools = Boolean(tools && tools.length > 0);
    const config: Record<string, unknown> = {
      systemInstruction: systemPrompt,
      temperature: hasTools ? 0.65 : 0.85,
      topP: 0.94,
    };

    if (hasTools && tools) {
      const declarations: FunctionDeclaration[] = tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters as FunctionDeclaration["parameters"],
      }));
      config.tools = [{ functionDeclarations: declarations }];
    }

    const now = Date.now();
    const available = this.models.filter((m) => (this.modelCooldowns.get(m) ?? 0) <= now);
    const candidates = available.length > 0 ? available : [this.models[0]];
    let lastErr: Error | null = null;

    for (const candidateModel of candidates) {
      try {
        const response = await ai.models.generateContent({
          model: candidateModel,
          contents,
          config,
        });

        const toolCalls: ToolCall[] = [];
        if (Array.isArray(response.functionCalls)) {
          response.functionCalls.forEach((fc, idx) => {
            if (fc.name) {
              toolCalls.push({
                id: fc.id || `call_gemini_${idx + 1}`,
                name: fc.name,
                arguments: (fc.args as Record<string, unknown>) || {},
              });
            }
          });
        }

        return {
          content: response.text ?? null,
          tool_calls: toolCalls,
          provider_mode: `Active (Google Gemini / ${candidateModel})`,
        };
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        lastErr = error;
        const isRateLimit = /429|quota|rate limit|resource_exhausted/i.test(error.message);
        const isModelNotFound = /404|not found|unsupported/i.test(error.message);
        if (isRateLimit) {
          this.modelCooldowns.set(candidateModel, Date.now() + 60_000);
          (error as Error & { isRateLimit?: boolean; retryAfterSeconds?: number }).isRateLimit = true;
          (error as Error & { retryAfterSeconds?: number }).retryAfterSeconds = 60;
        }
        if ((isRateLimit || isModelNotFound) && !this.clientOverride) {
          continue;
        }
        throw error;
      }
    }

    throw lastErr ?? new Error("Google Gemini failed to generate a response.");
  }
}
