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

interface GroqErrorInfo {
  status: number;
  message: string;
  code: string;
  failedGeneration: string;
  cleanDetail: string;
}

export function repairAndParseToolArgs(rawArgs: unknown): {
  ok: boolean;
  parsed: Record<string, unknown>;
} {
  if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    return { ok: true, parsed: rawArgs as Record<string, unknown> };
  }
  if (typeof rawArgs !== "string") {
    return { ok: false, parsed: {} };
  }

  const trimmed = rawArgs.trim();
  if (!trimmed) return { ok: true, parsed: {} };

  const stripFences = (s: string) =>
    s
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

  const tryParseObject = (s: string): Record<string, unknown> | null => {
    try {
      const val = JSON.parse(s);
      if (val && typeof val === "object" && !Array.isArray(val)) {
        return val as Record<string, unknown>;
      }
    } catch {
      // fall through
    }
    return null;
  };

  const candidates = [trimmed, stripFences(trimmed)];
  for (const c of candidates) {
    const direct = tryParseObject(c);
    if (direct) return { ok: true, parsed: direct };
  }

  // Repair unescaped control chars inside quoted JSON strings and trailing commas
  const base = stripFences(trimmed);
  const firstBrace = base.indexOf("{");
  const lastBrace = base.lastIndexOf("}");
  const sliced =
    firstBrace !== -1 && lastBrace > firstBrace
      ? base.slice(firstBrace, lastBrace + 1)
      : base;

  const repaired = sliced
    .replace(/"(?:\\.|[^"\\])*"/g, (quoted) =>
      quoted
        .replace(/\r/g, "\\r")
        .replace(/\n/g, "\\n")
        .replace(/\t/g, "\\t")
    )
    .replace(/,\s*([}\]])/g, "$1");

  const repairedObj = tryParseObject(repaired);
  if (repairedObj) return { ok: true, parsed: repairedObj };

  return { ok: false, parsed: {} };
}

function extractRecoverableToolCalls(
  failedGen: string,
  tools?: ToolDefinition[]
): ToolCall[] {
  if (!failedGen || !tools || tools.length === 0) return [];
  const allowedNames = new Set(tools.map((t) => t.name));
  const recovered: ToolCall[] = [];

  const fnMatches = Array.from(
    failedGen.matchAll(/<function=([a-zA-Z0-9_]+)\s*>?\s*([\s\S]*?)<\/function>/gi)
  );
  for (const m of fnMatches) {
    const name = m[1];
    if (!allowedNames.has(name)) continue;
    const parsed = repairAndParseToolArgs(m[2]);
    if (parsed.ok) {
      recovered.push({
        id: `call_groq_rec_${recovered.length + 1}`,
        name,
        arguments: parsed.parsed,
      });
    }
  }
  if (recovered.length > 0) return recovered;

  const obj = repairAndParseToolArgs(failedGen);
  if (
    obj.ok &&
    typeof obj.parsed.name === "string" &&
    allowedNames.has(obj.parsed.name)
  ) {
    const argsRes = repairAndParseToolArgs(obj.parsed.arguments ?? {});
    if (argsRes.ok) {
      return [
        {
          id: "call_groq_rec_1",
          name: obj.parsed.name,
          arguments: argsRes.parsed,
        },
      ];
    }
  }

  return [];
}

function isToolCallJson400Error(err: GroqErrorInfo): boolean {
  if (err.status !== 400) return false;
  const codeLower = err.code.toLowerCase();
  if (codeLower === "tool_use_failed" || codeLower === "json_validate_failed") {
    return true;
  }
  return /failed to parse tool call|tool.?call.?arguments.*json|tool_use_failed|failed to call a function|json_validate_failed|valid json/i.test(
    err.message
  );
}

function isToolChoiceNoneError(err: GroqErrorInfo): boolean {
  return /tool\s*choice\s*is\s*none|model\s*called\s*a\s*tool|called\s*a\s*tool/i.test(
    err.message
  );
}

function stripToolCallsFromText(text: string): string {
  if (!text) return "";
  return text
    .replace(/<function=[a-zA-Z0-9_]+\s*>?[\s\S]*?<\/function>/gi, "")
    .replace(/<function=[a-zA-Z0-9_]+\s*>?[\s\S]*$/gi, "")
    .trim();
}

function isPayloadTooLargeError(err: GroqErrorInfo): boolean {
  if (err.status === 413) return true;
  if (err.status === 429) return false;
  return /request too large|payload too large|entity too large|maximum context length|context_length_exceeded|reduce.*(?:length|size|tokens|message)/i.test(
    err.message
  );
}

function boundText(text: string, maxChars: number, label = "content"): string {
  if (text.length <= maxChars) return text;
  const keep = Math.max(80, maxChars - 60);
  return `${text.slice(0, keep)}\n... [${label} truncated ${text.length - keep} chars]`;
}

function stripOrphanTools(
  msgs: Array<Record<string, unknown>>
): Array<Record<string, unknown>> {
  const cleaned: Array<Record<string, unknown>> = [];
  let hasActiveToolCalls = false;
  for (const m of msgs) {
    if (m.role === "system") {
      cleaned.push(m);
      continue;
    }
    if (m.role === "tool" && !hasActiveToolCalls) {
      continue;
    }
    if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      hasActiveToolCalls = true;
    } else if (m.role !== "tool") {
      hasActiveToolCalls = false;
    }
    cleaned.push(m);
  }
  return cleaned;
}

export class GroqProvider implements BaseModelProvider {
  protected readonly providerName: string;
  protected readonly apiKey: string;
  protected readonly baseUrl: string;
  protected readonly model: string;
  protected readonly customHeaders: Record<string, string>;
  protected readonly fetchFn: GroqFetchFn;

  constructor(options?: {
    providerName?: string;
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    headers?: Record<string, string>;
    fetchFn?: GroqFetchFn;
  }) {
    this.providerName = options?.providerName ?? "Groq";
    this.apiKey = options?.apiKey ?? Config.GROQ_API_KEY;
    this.baseUrl = (options?.baseUrl ?? Config.GROQ_BASE_URL).replace(/\/+$/, "");
    this.model = options?.model ?? Config.GROQ_MODEL;
    this.customHeaders = options?.headers ?? {};
    this.fetchFn = options?.fetchFn ?? fetch;
  }

  isConfigured(): boolean {
    return isValidSecretKey(this.apiKey);
  }

  private buildApiMessages(
    messages: ChatMessage[],
    systemPrompt: string,
    limits?: {
      maxSystemChars?: number;
      maxMsgChars?: number;
      maxToolChars?: number;
      maxTotalChars?: number;
      keepRecent?: number;
      stripToolsHistory?: boolean;
    }
  ): Array<Record<string, unknown>> {
    const maxSystemChars = limits?.maxSystemChars ?? 2400;
    const maxMsgChars = limits?.maxMsgChars ?? 3200;
    const maxToolChars = limits?.maxToolChars ?? 2800;
    const maxTotalChars = limits?.maxTotalChars ?? 12000;
    const keepRecent = limits?.keepRecent ?? 2;
    const stripToolsHistory = Boolean(limits?.stripToolsHistory);

    const effectiveSys = stripToolsHistory
      ? `${systemPrompt}\nImportant: Do not call any tools or output <function=...> markup. Reply in plain text using the existing context.`
      : systemPrompt;

    const sysMsg: Record<string, unknown> = {
      role: "system",
      content: boundText(effectiveSys, maxSystemChars, "system"),
    };

    const bodyMsgs: Array<Record<string, unknown>> = [];
    for (const msg of messages) {
      const cap = msg.role === "tool" ? maxToolChars : maxMsgChars;
      const rawContent = msg.content || "";

      if (stripToolsHistory) {
        if (msg.role === "tool") {
          const toolLabel = msg.name ? ` (${msg.name})` : "";
          bodyMsgs.push({
            role: "user",
            content: boundText(
              `[Tool output${toolLabel}]: ${rawContent}`,
              cap,
              "tool"
            ),
          });
          continue;
        }
        if (msg.role === "assistant" && msg.tool_calls && msg.tool_calls.length > 0) {
          if (rawContent.trim()) {
            bodyMsgs.push({
              role: "assistant",
              content: boundText(stripToolCallsFromText(rawContent) || rawContent, cap, "assistant"),
            });
          }
          continue;
        }
      }

      const m: Record<string, unknown> = {
        role: msg.role,
        content: boundText(rawContent, cap, msg.role),
      };
      if (msg.name) m.name = msg.name;
      if (msg.tool_call_id) m.tool_call_id = msg.tool_call_id;
      if (!stripToolsHistory && msg.tool_calls && msg.tool_calls.length > 0) {
        m.tool_calls = msg.tool_calls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
        }));
      }
      bodyMsgs.push(m);
    }

    let cleanedBody = stripOrphanTools(bodyMsgs);
    const bodyCharLen = (arr: Array<Record<string, unknown>>) =>
      String(sysMsg.content || "").length +
      arr.reduce(
        (acc, m) =>
          acc +
          String(m.content || "").length +
          (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0),
        0
      );

    // Compact older tool/assistant outputs if total request still exceeds budget
    if (bodyCharLen(cleanedBody) > maxTotalChars && cleanedBody.length > keepRecent) {
      cleanedBody = cleanedBody.map((m, idx) => {
        if (
          idx < cleanedBody.length - keepRecent &&
          (m.role === "tool" || m.role === "assistant") &&
          typeof m.content === "string" &&
          m.content.length > 500
        ) {
          return {
            ...m,
            content: boundText(m.content, 500, `older ${String(m.role)}`),
          };
        }
        return m;
      });
    }

    // Drop oldest non-recent turn entries cleanly until within budget
    while (cleanedBody.length > keepRecent && bodyCharLen(cleanedBody) > maxTotalChars) {
      cleanedBody = stripOrphanTools(cleanedBody.slice(1));
    }

    return [sysMsg, ...cleanedBody];
  }

  private async readErrorInfo(res: Response): Promise<GroqErrorInfo> {
    let message = "";
    let code = "";
    let failedGeneration = "";
    try {
      const rawErr = await res.text();
      try {
        const parsed = JSON.parse(rawErr) as {
          error?: {
            message?: string;
            code?: string;
            failed_generation?: string;
          };
        };
        message = parsed?.error?.message || rawErr;
        code = parsed?.error?.code || "";
        failedGeneration = parsed?.error?.failed_generation || "";
      } catch {
        message = rawErr;
      }
    } catch {
      // ignore body read error
    }
    const cleanDetail = message
      ? `: ${redactSecrets(message).slice(0, 160)}`
      : "";
    return {
      status: res.status,
      message,
      code,
      failedGeneration,
      cleanDetail,
    };
  }

  private async postChatCompletion(
    url: string,
    payload: Record<string, unknown>
  ): Promise<Response> {
    return this.fetchFn(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
        ...this.customHeaders,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
    });
  }

  private async parseSuccessResponse(res: Response): Promise<ModelResponse> {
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
      const parsed = repairAndParseToolArgs(rawArgs);
      if (tc.function?.name) {
        toolCalls.push({
          id: tc.id || `call_${this.providerName.toLowerCase()}_${toolCalls.length + 1}`,
          name: tc.function.name,
          arguments: parsed.parsed,
        });
      }
    }

    return {
      content: message.content ?? null,
      tool_calls: toolCalls,
      provider_mode: `Active (${this.providerName} / ${this.model})`,
    };
  }

  async generate(
    messages: ChatMessage[],
    systemPrompt: string,
    tools?: ToolDefinition[]
  ): Promise<ModelResponse> {
    if (!this.isConfigured()) {
      throw new Error(`${this.providerName} API key is missing or unconfigured.`);
    }

    const url = this.baseUrl.endsWith("/chat/completions")
      ? this.baseUrl
      : `${this.baseUrl}/chat/completions`;

    const hasTools = Boolean(tools && tools.length > 0);
    const formatTools = (compactDesc = false) =>
      hasTools && tools
        ? tools.map((t) => ({
            type: "function",
            function: {
              name: t.name,
              description: compactDesc
                ? t.description.slice(0, 120)
                : t.description.slice(0, 260),
              parameters: t.parameters,
            },
          }))
        : undefined;

    const buildPayload = (
      sysPrompt: string,
      includeTools: boolean,
      temperature: number,
      opts?: {
        maxSystemChars?: number;
        maxMsgChars?: number;
        maxToolChars?: number;
        maxTotalChars?: number;
        keepRecent?: number;
        maxTokens?: number;
        compactTools?: boolean;
      }
    ): Record<string, unknown> => {
      const formattedTools = formatTools(opts?.compactTools);
      const useTools = Boolean(includeTools && formattedTools && formattedTools.length > 0);
      const p: Record<string, unknown> = {
        model: this.model,
        messages: this.buildApiMessages(messages, sysPrompt, {
          ...opts,
          stripToolsHistory: !useTools,
        }),
        temperature,
        max_tokens: opts?.maxTokens ?? 2048,
      };
      if (useTools && formattedTools) {
        p.tools = formattedTools;
        p.tool_choice = "auto";
      }
      if (!useTools || !Array.isArray(p.tools) || p.tools.length === 0 || p.tool_choice === "none") {
        delete p.tools;
        delete p.tool_choice;
      }
      return p;
    };

    const runCleanNoToolFallback = async (
      fallbackErr?: GroqErrorInfo
    ): Promise<ModelResponse> => {
      if (fallbackErr?.failedGeneration) {
        const cleanedText = stripToolCallsFromText(fallbackErr.failedGeneration);
        if (cleanedText && cleanedText.length >= 12) {
          return {
            content: cleanedText,
            tool_calls: [],
            provider_mode: `Active (${this.providerName} / ${this.model})`,
          };
        }
      }
      const textFallbackPrompt =
        systemPrompt +
        "\n\nRespond directly in clear plain text using the conversation history and any existing tool outputs (do not call any tools or output function-call syntax).";
      const cleanRes = await this.postChatCompletion(
        url,
        buildPayload(textFallbackPrompt, false, 0.2, {
          maxToolChars: 1400,
          maxTotalChars: 6500,
        })
      );
      if (cleanRes.ok) {
        const parsed = await this.parseSuccessResponse(cleanRes);
        const safeText = parsed.content
          ? stripToolCallsFromText(parsed.content) || parsed.content
          : "";
        return {
          content: safeText || "Completed summary using existing tool observations.",
          tool_calls: [],
          provider_mode: parsed.provider_mode,
        };
      }
      const cleanErr = await this.readErrorInfo(cleanRes);
      if (cleanErr.failedGeneration) {
        const cleaned = stripToolCallsFromText(cleanErr.failedGeneration);
        if (cleaned && cleaned.length >= 12) {
          return {
            content: cleaned,
            tool_calls: [],
            provider_mode: `Active (${this.providerName} / ${this.model})`,
          };
        }
      }
      if (isToolChoiceNoneError(cleanErr)) {
        return {
          content: "Ready to help—could you rephrase that briefly or confirm what you'd like me to do?",
          tool_calls: [],
          provider_mode: `Active (${this.providerName} / ${this.model})`,
        };
      }
      if (cleanRes.status === 429) {
        throw new Error(
          `${this.providerName} API rate limit exceeded (429)${cleanErr.cleanDetail}`
        );
      }
      throw new Error(
        `${this.providerName} API returned HTTP ${cleanErr.status}${cleanErr.cleanDetail}`
      );
    };

    const res = await this.postChatCompletion(
      url,
      buildPayload(systemPrompt, true, 0.4)
    );

    if (res.ok) {
      const parsed = await this.parseSuccessResponse(res);
      if (!hasTools && parsed.tool_calls.length > 0) {
        return {
          content:
            (parsed.content ? stripToolCallsFromText(parsed.content) : "") ||
            "Completed response in text-only mode.",
          tool_calls: [],
          provider_mode: parsed.provider_mode,
        };
      }
      return parsed;
    }

    if (res.status === 429) {
      const retryAfterHeader = res.headers.get("retry-after");
      const first429Err = await this.readErrorInfo(res);
      if (isToolChoiceNoneError(first429Err)) {
        if (hasTools) {
          const recovered = extractRecoverableToolCalls(first429Err.failedGeneration, tools);
          if (recovered.length > 0) {
            return {
              content: null,
              tool_calls: recovered,
              provider_mode: `Active (${this.providerName} / ${this.model})`,
            };
          }
        }
        return runCleanNoToolFallback(first429Err);
      }
      let waitMs = 1500;
      if (retryAfterHeader) {
        const parsedSec = parseFloat(retryAfterHeader);
        if (!isNaN(parsedSec) && parsedSec > 0) {
          waitMs = Math.min(Math.max(500, Math.round(parsedSec * 1000)), 3500);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs));

      const retry429Res = await this.postChatCompletion(
        url,
        buildPayload(systemPrompt, true, 0.3, {
          maxSystemChars: 1100,
          maxMsgChars: 900,
          maxToolChars: 700,
          maxTotalChars: 3800,
          keepRecent: 2,
          maxTokens: 1024,
          compactTools: true,
        })
      );
      if (retry429Res.ok) {
        const parsed = await this.parseSuccessResponse(retry429Res);
        if (!hasTools && parsed.tool_calls.length > 0) {
          return {
            content:
              (parsed.content ? stripToolCallsFromText(parsed.content) : "") ||
              "Completed response in text-only mode.",
            tool_calls: [],
            provider_mode: parsed.provider_mode,
          };
        }
        return parsed;
      }
      const retry429Err = await this.readErrorInfo(retry429Res);
      if (isToolChoiceNoneError(retry429Err)) {
        if (hasTools) {
          const recovered = extractRecoverableToolCalls(retry429Err.failedGeneration, tools);
          if (recovered.length > 0) {
            return {
              content: null,
              tool_calls: recovered,
              provider_mode: `Active (${this.providerName} / ${this.model})`,
            };
          }
        }
        return runCleanNoToolFallback(retry429Err);
      }
      throw new Error(
        `Groq API rate limit exceeded (429)${retry429Err.cleanDetail}`
      );
    }

    const firstErr = await this.readErrorInfo(res);

    // Recover cleanly when Groq rejects a no-tool stage with "Tool choice is none, but model called a tool"
    if (isToolChoiceNoneError(firstErr)) {
      if (hasTools) {
        const recovered = extractRecoverableToolCalls(firstErr.failedGeneration, tools);
        if (recovered.length > 0) {
          return {
            content: null,
            tool_calls: recovered,
            provider_mode: `Active (${this.providerName} / ${this.model})`,
          };
        }
      }
      return runCleanNoToolFallback(firstErr);
    }

    // Automatic trim-and-retry once when Groq rejects payload size (HTTP 413 / context limit)
    if (isPayloadTooLargeError(firstErr)) {
      const trimmedPrompt =
        boundText(systemPrompt, 1000, "system") +
        "\nNote: Older/verbose tool history was trimmed to fit request size limits.";
      const retry413Res = await this.postChatCompletion(
        url,
        buildPayload(trimmedPrompt, true, 0.3, {
          maxSystemChars: 1150,
          maxMsgChars: 1000,
          maxToolChars: 800,
          maxTotalChars: 4200,
          keepRecent: 2,
          maxTokens: 1024,
          compactTools: true,
        })
      );
      if (retry413Res.ok) {
        return this.parseSuccessResponse(retry413Res);
      }
      const retry413Err = await this.readErrorInfo(retry413Res);
      if (isToolChoiceNoneError(retry413Err)) {
        return runCleanNoToolFallback(retry413Err);
      }
      if (retry413Res.status === 429) {
        throw new Error(
          `Groq API rate limit exceeded (429)${retry413Err.cleanDetail}`
        );
      }
      throw new Error(
        `Groq API returned HTTP ${retry413Err.status}${retry413Err.cleanDetail}`
      );
    }

    // Resilient recovery for HTTP 400 tool-call JSON parsing failures
    if (isToolCallJson400Error(firstErr)) {
      if (!hasTools) {
        return runCleanNoToolFallback(firstErr);
      }
      const strictSystemPrompt =
        systemPrompt +
        "\n\nSTRICT TOOL-CALL JSON RULE: Whenever calling any tool, output strictly valid RFC 8259 JSON for function arguments (double-quoted keys and strings, escaped newlines \\n inside strings, zero unescaped line breaks or trailing commas, and no extra prose).";

      const retryRes = await this.postChatCompletion(
        url,
        buildPayload(strictSystemPrompt, true, 0.1)
      );
      if (retryRes.ok) {
        return this.parseSuccessResponse(retryRes);
      }

      const retryErr = await this.readErrorInfo(retryRes);
      if (isToolChoiceNoneError(retryErr)) {
        return runCleanNoToolFallback(retryErr);
      }
      if (retryRes.status === 429) {
        throw new Error(`Groq API rate limit exceeded (429)${retryErr.cleanDetail}`);
      }

      // Check if Groq returned a recoverable failed_generation tool call
      const recoveredCalls = extractRecoverableToolCalls(
        retryErr.failedGeneration || firstErr.failedGeneration,
        tools
      );
      if (recoveredCalls.length > 0) {
        return {
          content: null,
          tool_calls: recoveredCalls,
          provider_mode: `Active (${this.providerName} / ${this.model})`,
        };
      }

      // Clean text-mode fallback inside provider so the turn succeeds without dropping into an error fallback
      return runCleanNoToolFallback(retryErr);
    }

    throw new Error(
      `${this.providerName} API returned HTTP ${firstErr.status}${firstErr.cleanDetail}`
    );
  }
}

export class OpenAICompatibleProvider extends GroqProvider {}

