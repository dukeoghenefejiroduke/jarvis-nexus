import { Config, isValidSecretKey } from "./config.js";
import type {
  BaseModelProvider,
  ChatMessage,
  ModelResponse,
  ToolCall,
  ToolDefinition,
} from "./models.js";
import { redactSecrets } from "./security.js";

export type GroqFetchFn = typeof fetch;

export class GroqProvider implements BaseModelProvider {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly fetchFn: GroqFetchFn;

  constructor(options?: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    fetchFn?: GroqFetchFn;
  }) {
    this.apiKey = options?.apiKey ?? Config.GROQ_API_KEY;
    this.baseUrl = (options?.baseUrl ?? Config.GROQ_BASE_URL).replace(/\/+$/, "");
    this.model = options?.model ?? Config.GROQ_MODEL;
    this.fetchFn = options?.fetchFn ?? fetch;
  }

  isConfigured(): boolean {
    return isValidSecretKey(this.apiKey);
  }

  async generate(
    messages: ChatMessage[],
    systemPrompt: string,
    tools?: ToolDefinition[]
  ): Promise<ModelResponse> {
    if (!this.isConfigured()) {
      throw new Error("GROQ_API_KEY is missing or unconfigured.");
    }

    const url = this.baseUrl.endsWith("/chat/completions")
      ? this.baseUrl
      : `${this.baseUrl}/chat/completions`;
    const apiMessages: Array<Record<string, unknown>> = [
      { role: "system", content: systemPrompt },
    ];

    let hasActiveToolCalls = false;
    for (const msg of messages) {
      if (msg.role === "tool" && !hasActiveToolCalls) {
        continue;
      }
      const m: Record<string, unknown> = {
        role: msg.role,
        content: msg.content || "",
      };
      if (msg.name) m.name = msg.name;
      if (msg.tool_call_id) m.tool_call_id = msg.tool_call_id;
      if (msg.tool_calls && msg.tool_calls.length > 0) {
        m.tool_calls = msg.tool_calls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
        }));
        hasActiveToolCalls = true;
      } else if (msg.role !== "tool") {
        hasActiveToolCalls = false;
      }
      apiMessages.push(m);
    }

    const payload: Record<string, unknown> = {
      model: this.model,
      messages: apiMessages,
      temperature: 0.4,
      max_tokens: 4096,
    };

    if (tools && tools.length > 0) {
      payload.tools = tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      payload.tool_choice = "auto";
    }

    const res = await this.fetchFn(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
    });

    if (!res.ok) {
      let detail = "";
      try {
        const rawErr = await res.text();
        const parsed = JSON.parse(rawErr) as { error?: { message?: string } };
        detail = parsed?.error?.message || rawErr;
      } catch {
        // ignore parse failure
      }
      const cleanDetail = detail ? `: ${redactSecrets(detail).slice(0, 160)}` : "";
      if (res.status === 429) {
        throw new Error(`Groq API rate limit exceeded (429)${cleanDetail}`);
      }
      throw new Error(`Groq API returned HTTP ${res.status}${cleanDetail}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: {
              name?: string;
              arguments?: string | Record<string, unknown>;
            };
          }>;
        };
      }>;
    };

    const message = data.choices?.[0]?.message ?? {};
    const toolCalls: ToolCall[] = [];
    for (const tc of message.tool_calls ?? []) {
      const rawArgs = tc.function?.arguments ?? "{}";
      let parsedArgs: Record<string, unknown> = {};
      if (typeof rawArgs === "string") {
        try {
          parsedArgs = JSON.parse(rawArgs) as Record<string, unknown>;
        } catch {
          parsedArgs = {};
        }
      } else if (rawArgs && typeof rawArgs === "object") {
        parsedArgs = rawArgs;
      }
      if (tc.function?.name) {
        toolCalls.push({
          id: tc.id || `call_groq_${toolCalls.length + 1}`,
          name: tc.function.name,
          arguments: parsedArgs,
        });
      }
    }

    return {
      content: message.content ?? null,
      tool_calls: toolCalls,
      provider_mode: `Active (Groq / ${this.model})`,
    };
  }
}
