import { GoogleGenAI, type FunctionDeclaration, type Part } from "@google/genai";
import { Config } from "./config.js";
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
    this.clientOverride = options?.client;
  }

  isConfigured(): boolean {
    return Boolean(
      this.apiKey &&
        !["your_gemini_api_key_here", "your_api_key_here"].includes(
          this.apiKey.trim()
        )
    );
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

    const parts: Part[] = [];
    for (const msg of messages) {
      if (msg.role === "tool") {
        parts.push({
          text: `[Tool Result - ${msg.name || "tool"}]: ${msg.content}`,
        });
      } else if (msg.role === "assistant" && msg.content) {
        parts.push({ text: `[Assistant]: ${msg.content}` });
      } else if (msg.role === "user") {
        if (msg.images && msg.images.length > 0) {
          for (const img of msg.images) {
            parts.push({
              inlineData: {
                mimeType: img.mimeType,
                data: img.base64Data,
              },
            });
          }
        }
        if (msg.content) {
          parts.push({ text: `[User]: ${msg.content}` });
        }
      }
    }

    if (parts.length === 0) {
      parts.push({ text: "Hello" });
    }

    const config: Record<string, unknown> = {
      systemInstruction: systemPrompt,
    };

    if (tools && tools.length > 0) {
      const declarations: FunctionDeclaration[] = tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters as FunctionDeclaration["parameters"],
      }));
      config.tools = [{ functionDeclarations: declarations }];
    }

    const response = await ai.models.generateContent({
      model: this.model,
      contents: { parts },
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
      provider_mode: `Active (Google Gemini / ${this.model})`,
    };
  }
}
