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

type LegacyGeminiClient = {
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

type InteractionsGeminiClient = {
  interactions: {
    create: (params: Record<string, unknown>) => Promise<unknown>;
  };
};

export type GeminiClientOverride = LegacyGeminiClient | InteractionsGeminiClient;

function createStandardGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function createAudioGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: {
      timeout: 120_000,
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function isGemini4OrHelium(model: string): boolean {
  return /^gemini-(?:4-|helium\b)/i.test(model);
}

type InteractionContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mime_type: string }
  | { type: "function_call"; id: string; name: string; arguments: Record<string, unknown> }
  | { type: "function_result"; call_id: string; name?: string; result: string; is_error?: boolean };

function buildInteractionSteps(messages: ChatMessage[]): InteractionContentBlock[] {
  const steps: InteractionContentBlock[] = [];
  for (const msg of messages) {
    if (msg.role === "tool") {
      steps.push({
        type: "text",
        text: `[Tool Result - ${msg.name || "tool"}]: ${String(msg.content || "")}`,
      });
    } else if (msg.role === "assistant") {
      if (msg.content) {
        steps.push({ type: "text", text: msg.content });
      }
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        const callSummary = msg.tool_calls
          .map((tc) => `${tc.name}(${JSON.stringify(tc.arguments || {})})`)
          .join("; ");
        steps.push({
          type: "text",
          text: `[Called tool(s): ${callSummary}]`,
        });
      }
    } else if (msg.role === "user") {
      if (msg.images && msg.images.length > 0) {
        for (const img of msg.images) {
          if (img.label) {
            steps.push({ type: "text", text: `[Visual Frame: ${img.label}]` });
          }
          steps.push({
            type: "image",
            data: img.base64Data,
            mime_type: img.mimeType,
          });
        }
      }
      if (msg.content) {
        steps.push({ type: "text", text: msg.content });
      }
    }
  }

  if (steps.length === 0) {
    steps.push({ type: "text", text: "Hello" });
  }
  return steps;
}

function parseInteractionOutputs(interaction: unknown): {
  text: string | null;
  toolCalls: ToolCall[];
  citations: Array<{ title: string; url: string }>;
  truncated: boolean;
} {
  const rec = (interaction && typeof interaction === "object"
    ? interaction
    : {}) as {
    output_text?: string;
    status?: string;
    stop_reason?: string;
    finish_reason?: string;
    steps?: Array<{
      type?: string;
      id?: string;
      name?: string;
      arguments?: Record<string, unknown>;
      content?: Array<{
        type?: string;
        text?: string;
        annotations?: Array<{
          type?: string;
          title?: string;
          url?: string;
        }>;
      }>;
      result?: unknown;
    }>;
    outputs?: Array<{
      type?: string;
      text?: string;
      id?: string;
      name?: string;
      arguments?: Record<string, unknown>;
      annotations?: Array<{
        type?: string;
        title?: string;
        url?: string;
      }>;
    }>;
  };

  const textParts: string[] = [];
  const toolCalls: ToolCall[] = [];
  const citations: Array<{ title: string; url: string }> = [];
  const seenUrls = new Set<string>();
  const addCitation = (title?: unknown, url?: unknown) => {
    const cleanUrl = typeof url === "string" ? url.trim() : "";
    if (!cleanUrl || seenUrls.has(cleanUrl)) return;
    seenUrls.add(cleanUrl);
    citations.push({
      title: String(title || cleanUrl).trim(),
      url: cleanUrl,
    });
  };

  // Current @google/genai Interactions API returns `steps`
  const steps = Array.isArray(rec.steps) ? rec.steps : [];
  for (const step of steps) {
    if (!step || typeof step !== "object") continue;
    if (step.type === "model_output" && Array.isArray(step.content)) {
      for (const part of step.content) {
        if (!part || typeof part !== "object") continue;
        if (part.type === "text" && typeof part.text === "string" && part.text) {
          textParts.push(part.text);
          if (Array.isArray(part.annotations)) {
            for (const ann of part.annotations) {
              if (ann && (ann.type === "url_citation" || ann.url)) {
                addCitation(ann.title, ann.url);
              }
            }
          }
        }
      }
    } else if (step.type === "function_call" && step.name) {
      toolCalls.push({
        id: step.id || `call_gemini_${toolCalls.length + 1}`,
        name: step.name,
        arguments: (step.arguments as Record<string, unknown>) || {},
      });
    } else if (step.type === "google_search_result" && Array.isArray(step.result)) {
      for (const item of step.result) {
        if (item && typeof item === "object") {
          const it = item as { title?: unknown; url?: unknown };
          addCitation(it.title, it.url);
        }
      }
    }
  }

  // Legacy `outputs` shape (kept for backward compatibility with older test doubles)
  const outputs = Array.isArray(rec.outputs) ? rec.outputs : [];
  for (const out of outputs) {
    if (!out || typeof out !== "object") continue;
    if (out.type === "text" && typeof out.text === "string" && out.text) {
      textParts.push(out.text);
      if (Array.isArray(out.annotations)) {
        for (const ann of out.annotations) {
          if (ann && ann.type === "url_citation") {
            addCitation(ann.title, ann.url);
          }
        }
      }
    } else if (out.type === "function_call" && out.name) {
      toolCalls.push({
        id: out.id || `call_gemini_${toolCalls.length + 1}`,
        name: out.name,
        arguments: (out.arguments as Record<string, unknown>) || {},
      });
    }
  }

  const combinedText =
    textParts.length > 0
      ? textParts.join("")
      : typeof rec.output_text === "string" && rec.output_text
        ? rec.output_text
        : null;

  const truncated = Boolean(
    (typeof rec.status === "string" && /^incomplete$/i.test(rec.status)) ||
      (typeof rec.stop_reason === "string" && /max_tokens|length/i.test(rec.stop_reason)) ||
      (typeof rec.finish_reason === "string" && /max_tokens|length/i.test(rec.finish_reason))
  );

  return {
    text: combinedText,
    toolCalls,
    citations,
    truncated,
  };
}

function extractMediaFromInteraction(
  interaction: unknown,
  kind: "audio" | "image"
): { data: string; mime_type?: string } | null {
  const rec = (interaction && typeof interaction === "object" ? interaction : {}) as {
    output_audio?: { data?: string; mime_type?: string };
    output_image?: { data?: string; mime_type?: string };
    steps?: Array<{
      type?: string;
      content?: Array<{ type?: string; data?: string; mime_type?: string }>;
    }>;
    outputs?: Array<{ type?: string; data?: string; mime_type?: string }>;
  };

  const helper = kind === "audio" ? rec.output_audio : rec.output_image;
  if (helper?.data) return { data: helper.data, mime_type: helper.mime_type };

  if (Array.isArray(rec.steps)) {
    for (let i = rec.steps.length - 1; i >= 0; i--) {
      const step = rec.steps[i];
      if (step?.type === "model_output" && Array.isArray(step.content)) {
        for (const part of step.content) {
          if (part?.type === kind && part.data) {
            return { data: part.data, mime_type: part.mime_type };
          }
        }
      }
    }
  }

  if (Array.isArray(rec.outputs)) {
    const found = rec.outputs.find((o) => o && o.type === kind && o.data);
    if (found?.data) return { data: found.data, mime_type: found.mime_type };
  }

  return null;
}

export class GeminiProvider implements BaseModelProvider {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly models: string[];
  private readonly timeoutMs: number;
  private readonly modelCooldowns = new Map<string, number>();
  private readonly clientOverride?: GeminiClientOverride;

  constructor(options?: {
    apiKey?: string;
    model?: string;
    models?: string[];
    timeoutMs?: number;
    client?: GeminiClientOverride;
  }) {
    this.apiKey = options?.apiKey ?? Config.GEMINI_API_KEY;
    this.model = options?.model ?? Config.GEMINI_MODEL;
    this.timeoutMs =
      typeof options?.timeoutMs === "number" && options.timeoutMs > 0
        ? options.timeoutMs
        : 25_000;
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
    tools?: ToolDefinition[],
    _options?: { preferFastLiteModel?: boolean }
  ): Promise<ModelResponse> {
    if (!this.isConfigured() && !this.clientOverride) {
      throw new Error("GEMINI_API_KEY is missing or unconfigured.");
    }

    const ai = this.clientOverride ?? createStandardGeminiClient(this.apiKey);
    const hasTools = Boolean(tools && tools.length > 0);
    const now = Date.now();
    const baseModels =
      !this.clientOverride && _options?.preferFastLiteModel
        ? [
            ...this.models.filter((m) => /flash-lite/i.test(m)),
            ...this.models.filter((m) => /helium/i.test(m)),
            ...this.models.filter((m) => !/flash-lite|helium/i.test(m)),
          ]
        : this.models;
    const available = baseModels.filter((m) => (this.modelCooldowns.get(m) ?? 0) <= now);
    const candidates = available.length > 0 ? available : [baseModels[0]];
    let lastErr: Error | null = null;

    // Support injected unit-test doubles that only expose models.generateContent
    const useLegacyClient =
      Boolean(this.clientOverride) &&
      !("interactions" in ai && (ai as InteractionsGeminiClient).interactions?.create) &&
      "models" in ai &&
      Boolean((ai as LegacyGeminiClient).models?.generateContent);

    if (useLegacyClient) {
      const legacyAi = ai as LegacyGeminiClient;
      type GeminiPart =
        | { text: string }
        | { inlineData: { mimeType: string; data: string } };
      type GeminiContent = { role: "user" | "model"; parts: GeminiPart[] };
      const contents: GeminiContent[] = [];
      const pushTurn = (role: "user" | "model", turnParts: GeminiPart[]) => {
        if (turnParts.length === 0) return;
        const last = contents[contents.length - 1];
        if (last && last.role === role) last.parts.push(...turnParts);
        else contents.push({ role, parts: [...turnParts] });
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
              if (img.label) userParts.push({ text: `[Visual Frame: ${img.label}]` });
              userParts.push({ inlineData: { mimeType: img.mimeType, data: img.base64Data } });
            }
          }
          if (msg.content) userParts.push({ text: msg.content });
          pushTurn("user", userParts);
        }
      }
      if (contents.length === 0) contents.push({ role: "user", parts: [{ text: "Hello" }] });
      if (contents[0].role !== "user") contents.unshift({ role: "user", parts: [{ text: "Continue." }] });

      const declarations: FunctionDeclaration[] =
        hasTools && tools
          ? tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: t.parameters as FunctionDeclaration["parameters"],
            }))
          : [];
      const candidateModel = candidates[0];
      const config: Record<string, unknown> = { systemInstruction: systemPrompt };
      if (!isGemini4OrHelium(candidateModel)) {
        config.temperature = hasTools ? 0.65 : 0.85;
        config.topP = 0.94;
      }
      if (declarations.length > 0) {
        config.tools = [{ functionDeclarations: declarations }];
      }
      const legacyStart = Date.now();
      let legacyTimer: ReturnType<typeof setTimeout> | undefined;
      let response: Awaited<ReturnType<LegacyGeminiClient["models"]["generateContent"]>>;
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          legacyTimer = setTimeout(() => {
            const timeoutErr = new Error(
              `Gemini request timeout after ${this.timeoutMs}ms on ${candidateModel}`
            );
            timeoutErr.name = "TimeoutError";
            reject(timeoutErr);
          }, this.timeoutMs);
        });
        response = await Promise.race([
          legacyAi.models.generateContent({
            model: candidateModel,
            contents,
            config,
          }),
          timeoutPromise,
        ]);
        console.log(
          `[LLM] provider=gemini model=${candidateModel} status=200 latency_ms=${Date.now() - legacyStart}`
        );
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        const isTimeout =
          error.name === "TimeoutError" || /timeout|timed out|abort/i.test(error.message);
        console.warn(
          `[LLM] provider=gemini model=${candidateModel} status=${isTimeout ? "timeout" : "error"} latency_ms=${Date.now() - legacyStart}`
        );
        throw error;
      } finally {
        if (legacyTimer) clearTimeout(legacyTimer);
      }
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
    }

    const interactionsClient = ai as InteractionsGeminiClient;
    const steps = buildInteractionSteps(messages);
    const interactionTools =
      hasTools && tools
        ? tools.map((t) => ({
            type: "function",
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          }))
        : undefined;

    for (const candidateModel of candidates) {
      const params: Record<string, unknown> = {
        model: candidateModel,
        input: steps,
        system_instruction: systemPrompt,
        store: false,
      };
      if (isGemini4OrHelium(candidateModel)) {
        params.generation_config = {
          thinking_level: "low",
        };
      } else {
        params.generation_config = {
          temperature: hasTools ? 0.65 : 0.85,
          top_p: 0.94,
        };
      }
      if (interactionTools && interactionTools.length > 0) {
        params.tools = interactionTools;
      }

      const hasNextCandidate = candidateModel !== candidates[candidates.length - 1];
      const effectiveTimeoutMs =
        !this.clientOverride && hasNextCandidate
          ? Math.min(this.timeoutMs, 14_000)
          : this.timeoutMs;

      const attemptStart = Date.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const timeoutErr = new Error(
              `Gemini request timeout after ${effectiveTimeoutMs}ms on ${candidateModel}`
            );
            timeoutErr.name = "TimeoutError";
            reject(timeoutErr);
          }, effectiveTimeoutMs);
        });
        const interaction = await Promise.race([
          interactionsClient.interactions.create(params),
          timeoutPromise,
        ]);
        const latencyMs = Date.now() - attemptStart;
        console.log(
          `[LLM] provider=gemini model=${candidateModel} status=200 latency_ms=${latencyMs}`
        );

        const parsed = parseInteractionOutputs(interaction);
        const hasText = typeof parsed.text === "string" && parsed.text.trim().length > 0;
        const hasCalls = Array.isArray(parsed.toolCalls) && parsed.toolCalls.length > 0;
        if (!hasText && !hasCalls && hasNextCandidate) {
          this.modelCooldowns.set(candidateModel, Date.now() + 30_000);
          lastErr = new Error(`Gemini returned an empty response on ${candidateModel}.`);
          continue;
        }
        let finalText = parsed.text;
        if (parsed.truncated && finalText && finalText.trim().length > 20 && !hasCalls) {
          try {
            const contInteraction = await Promise.race([
              interactionsClient.interactions.create({
                model: candidateModel,
                input: [
                  ...steps,
                  { type: "text", text: finalText },
                  {
                    type: "text",
                    text: "Your previous reply was cut off. Continue directly from where you stopped without repeating earlier text, and finish completely.",
                  },
                ],
                system_instruction: systemPrompt,
                store: false,
                ...(isGemini4OrHelium(candidateModel)
                  ? { generation_config: { thinking_level: "low" } }
                  : { generation_config: { temperature: 0.6, top_p: 0.94 } }),
              }),
              new Promise<never>((_, reject) => {
                setTimeout(() => reject(new Error("Continuation timeout")), 12_000);
              }),
            ]);
            const contParsed = parseInteractionOutputs(contInteraction);
            if (contParsed.text && contParsed.text.trim()) {
              const a = finalText.trimEnd();
              const b = contParsed.text.trimStart();
              finalText = /[a-zA-Z0-9,;:]$/.test(a) && /^[a-zA-Z0-9]/.test(b) ? `${a} ${b}` : `${a}${b}`;
            }
          } catch {
            // Keep initial response cleanly if continuation fails
          }
        }
        return {
          content: finalText,
          tool_calls: parsed.toolCalls,
          provider_mode: `Active (Google Gemini / ${candidateModel})`,
        };
      } catch (err) {
        const latencyMs = Date.now() - attemptStart;
        const error = err instanceof Error ? err : new Error(String(err));
        lastErr = error;
        const statusMatch = error.message.match(/\b(400|401|403|404|408|429|500|502|503|504)\b/);
        const isTimeout =
          error.name === "TimeoutError" || /timeout|timed out|abort/i.test(error.message);
        const isRateLimit = /429|quota|rate limit|resource_exhausted/i.test(error.message);
        const isModelNotFound = /404|not found|unsupported/i.test(error.message);
        const isTransientOverload = /503|unavailable|overloaded|502|504/i.test(error.message);
        const loggedStatus = isTimeout
          ? "timeout"
          : statusMatch
            ? statusMatch[1]
            : isRateLimit
              ? "429"
              : isModelNotFound
                ? "404"
                : isTransientOverload
                  ? "503"
                  : "error";
        console.warn(
          `[LLM] provider=gemini model=${candidateModel} status=${loggedStatus} latency_ms=${latencyMs}`
        );
        if (isRateLimit) {
          this.modelCooldowns.set(candidateModel, Date.now() + 60_000);
          (error as Error & { isRateLimit?: boolean; retryAfterSeconds?: number }).isRateLimit = true;
          (error as Error & { retryAfterSeconds?: number }).retryAfterSeconds = 60;
        }
        if (isTimeout || isTransientOverload) {
          this.modelCooldowns.set(candidateModel, Date.now() + 180_000);
          (error as Error & { isTimeoutOrOverload?: boolean }).isTimeoutOrOverload = true;
        }
        if (
          (isRateLimit || isModelNotFound || isTransientOverload || isTimeout) &&
          !this.clientOverride
        ) {
          continue;
        }
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    throw lastErr ?? new Error("Google Gemini failed to generate a response.");
  }

  async *generateStream(
    messages: ChatMessage[],
    systemPrompt: string,
    tools?: ToolDefinition[]
  ): AsyncGenerator<
    | { type: "delta"; text: string; model: string }
    | { type: "done"; response: ModelResponse },
    void,
    unknown
  > {
    if (!this.isConfigured() && !this.clientOverride) {
      throw new Error("GEMINI_API_KEY is missing or unconfigured.");
    }
    const ai = this.clientOverride ?? createStandardGeminiClient(this.apiKey);
    const hasTools = Boolean(tools && tools.length > 0);
    if (!("interactions" in ai) || typeof ai.interactions?.create !== "function") {
      const full = await this.generate(messages, systemPrompt, tools);
      if (full.content) {
        yield { type: "delta", text: full.content, model: this.model };
      }
      yield { type: "done", response: full };
      return;
    }

    const steps = buildInteractionSteps(messages);
    const interactionTools =
      hasTools && tools
        ? tools.map((t) => ({
            type: "function",
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          }))
        : undefined;

    const now = Date.now();
    const available = this.models.filter((m) => (this.modelCooldowns.get(m) ?? 0) <= now);
    const candidates = available.length > 0 ? available : [this.models[0]];
    let lastErr: Error | null = null;

    for (const candidateModel of candidates) {
      const params: Record<string, unknown> = {
        model: candidateModel,
        input: steps,
        system_instruction: systemPrompt,
        stream: true,
        store: false,
      };
      if (isGemini4OrHelium(candidateModel)) {
        params.generation_config = {
          thinking_level: "low",
        };
      } else {
        params.generation_config = {
          temperature: hasTools ? 0.65 : 0.85,
          top_p: 0.94,
        };
      }
      if (interactionTools && interactionTools.length > 0) {
        params.tools = interactionTools;
      }

      try {
        const stream = (await (ai as InteractionsGeminiClient).interactions.create(
          params
        )) as AsyncIterable<{
          event_type?: string;
          delta?: { type?: string; text?: string; id?: string; name?: string; arguments?: Record<string, unknown> };
          interaction?: unknown;
        }>;
        const textChunks: string[] = [];
        const toolCalls: ToolCall[] = [];
        let finalInteraction: unknown = null;

        for await (const chunk of stream) {
          if (chunk.event_type === "step.delta" || chunk.event_type === "content.delta") {
            if (chunk.delta?.type === "text" && chunk.delta.text) {
              textChunks.push(chunk.delta.text);
              yield { type: "delta", text: chunk.delta.text, model: candidateModel };
            } else if (chunk.delta?.type === "function_call" && chunk.delta.name) {
              toolCalls.push({
                id: chunk.delta.id || `call_gemini_${toolCalls.length + 1}`,
                name: chunk.delta.name,
                arguments: chunk.delta.arguments || {},
              });
            }
          } else if (
            (chunk.event_type === "interaction.completed" || chunk.event_type === "interaction.complete") &&
            chunk.interaction
          ) {
            finalInteraction = chunk.interaction;
          }
        }

        const parsedFinal = finalInteraction ? parseInteractionOutputs(finalInteraction) : null;
        const finalText = textChunks.length > 0 ? textChunks.join("") : parsedFinal?.text ?? null;
        const finalTools = toolCalls.length > 0 ? toolCalls : parsedFinal?.toolCalls ?? [];
        yield {
          type: "done",
          response: {
            content: finalText,
            tool_calls: finalTools,
            provider_mode: `Active (Google Gemini / ${candidateModel})`,
          },
        };
        return;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        lastErr = error;
        const isRateLimit = /429|quota|rate limit|resource_exhausted/i.test(error.message);
        const isTimeoutOrOverload = /503|unavailable|overloaded|502|504|timeout/i.test(error.message);
        const isRetryable = isRateLimit || isTimeoutOrOverload || /404|not found|unsupported/i.test(error.message);
        if (isRateLimit) {
          this.modelCooldowns.set(candidateModel, Date.now() + 60_000);
        } else if (isTimeoutOrOverload) {
          this.modelCooldowns.set(candidateModel, Date.now() + 180_000);
        }
        if (isRetryable && !this.clientOverride) {
          continue;
        }
        throw error;
      }
    }

    throw lastErr ?? new Error("Google Gemini streaming failed.");
  }
}

export async function geminiGoogleSearch(options: {
  query: string;
  apiKey?: string;
}): Promise<{
  ok: boolean;
  summary: string;
  citations: Array<{ title: string; url: string }>;
  error?: string;
}> {
  const apiKey = (options.apiKey ?? Config.GEMINI_API_KEY).trim();
  if (!isValidSecretKey(apiKey)) {
    return { ok: false, summary: "", citations: [], error: "GEMINI_API_KEY not configured." };
  }
  const cleanQuery = String(options.query || "").trim();
  if (!cleanQuery) {
    return { ok: false, summary: "", citations: [], error: "Empty search query." };
  }

  const ai = createStandardGeminiClient(apiKey);
  try {
    const interaction = await (ai.interactions.create as (p: Record<string, unknown>) => Promise<unknown>)({
      model: "gemini-helium",
      input: `Search the web and provide an accurate, concise, up-to-date factual answer for: ${cleanQuery}`,
      tools: [{ type: "google_search" }],
      generation_config: { thinking_level: "low" },
      store: false,
    });
    const parsed = parseInteractionOutputs(interaction);
    const summary = String(parsed.text || "").trim();
    if (!summary) {
      return { ok: false, summary: "", citations: [], error: "No grounded results returned." };
    }
    return { ok: true, summary, citations: parsed.citations };
  } catch (err) {
    return {
      ok: false,
      summary: "",
      citations: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function transcribeAudioWithGemini(options: {
  audioBuffer: Buffer;
  mimeType: string;
  language?: string;
  apiKey?: string;
}): Promise<{
  ok: boolean;
  text: string;
  provider?: string;
  model?: string;
  error?: string;
}> {
  const apiKey = (options.apiKey ?? Config.GEMINI_API_KEY).trim();
  if (!isValidSecretKey(apiKey)) {
    return { ok: false, text: "", error: "GEMINI_API_KEY not configured." };
  }
  if (!options.audioBuffer || options.audioBuffer.length === 0) {
    return { ok: false, text: "", error: "Empty audio buffer." };
  }

  const audioAi = createAudioGeminiClient(apiKey);
  const cleanMime = String(options.mimeType || "audio/webm").split(";")[0].trim() || "audio/webm";
  const promptText = options.language
    ? `Transcribe the speech in language '${options.language}' verbatim with accurate punctuation. Return only the spoken transcript.`
    : "Transcribe the speech accurately with punctuation. Return only the spoken transcript.";

  try {
    const interaction = await (audioAi.interactions.create as (p: Record<string, unknown>) => Promise<unknown>)({
      model: "gemini-3.5-transcribe",
      input: [
        { type: "text", text: promptText },
        {
          type: "audio",
          data: options.audioBuffer.toString("base64"),
          mime_type: cleanMime,
        },
      ],
      store: false,
    });
    const parsed = parseInteractionOutputs(interaction);
    const text = String(parsed.text || "").trim();
    if (!text) {
      return { ok: false, text: "", error: "Empty transcription output from Gemini." };
    }
    return {
      ok: true,
      text,
      provider: "gemini",
      model: "gemini-3.5-transcribe",
    };
  } catch (err) {
    return {
      ok: false,
      text: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function mapAgentToGeminiVoice(agentKey: string, voiceHint?: string): string {
  const key = String(agentKey || "").toLowerCase().trim();
  const hint = String(voiceHint || "").toLowerCase();
  if (key === "friday") return "Aoede";
  if (key === "karen") return "Kore";
  if (key === "evie" || key === "natalie" || key === "miss_minutes" || key === "jocasta" || key === "veronica" || key === "shuri") {
    return key === "jocasta" || key === "veronica" ? "Kore" : "Aoede";
  }
  if (key === "ultron" || key === "supreme_intelligence") return "Fenrir";
  if (key === "griot" || key === "tadashi" || key === "tony_stark_ai" || key === "tony") return "Puck";
  if (key === "vision" || key === "jarvis") return "Charon";
  if (/warm|clear|bright|female/i.test(hint)) return "Aoede";
  return "Charon";
}

export async function synthesizeSpeechWithGemini(options: {
  text: string;
  voiceName?: string;
  apiKey?: string;
}): Promise<{
  ok: boolean;
  audioBase64?: string;
  mimeType?: string;
  voiceName?: string;
  error?: string;
}> {
  const apiKey = (options.apiKey ?? Config.GEMINI_API_KEY).trim();
  if (!isValidSecretKey(apiKey)) {
    return { ok: false, error: "GEMINI_API_KEY not configured." };
  }
  const cleanText = String(options.text || "").trim().slice(0, 1400);
  if (!cleanText) {
    return { ok: false, error: "Missing speech text." };
  }

  const voice = options.voiceName || "Charon";
  const audioAi = createAudioGeminiClient(apiKey);
  try {
    const interaction = await (audioAi.interactions.create as (p: Record<string, unknown>) => Promise<unknown>)({
      model: "gemini-3.8-flash-lite-tts",
      input: [{ type: "text", text: cleanText }],
      response_format: {
        type: "audio",
      },
      generation_config: {
        speech_config: [{ language: "en-US", voice }],
      },
      store: false,
    });
    const audioOut = extractMediaFromInteraction(interaction, "audio");
    if (!audioOut?.data) {
      return { ok: false, error: "No audio bytes returned by Gemini TTS." };
    }
    return {
      ok: true,
      audioBase64: audioOut.data,
      mimeType: audioOut.mime_type || "audio/wav",
      voiceName: voice,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function generateImageWithGemini(options: {
  prompt: string;
  aspectRatio?: "1:1" | "16:9" | "9:16" | "4:3" | "3:4";
  apiKey?: string;
}): Promise<{
  ok: boolean;
  mimeType?: string;
  base64Data?: string;
  dataUrl?: string;
  error?: string;
}> {
  const apiKey = (options.apiKey ?? Config.GEMINI_API_KEY).trim();
  if (!isValidSecretKey(apiKey)) {
    return { ok: false, error: "GEMINI_API_KEY not configured." };
  }
  const cleanPrompt = String(options.prompt || "").trim().slice(0, 1200);
  if (!cleanPrompt) {
    return { ok: false, error: "Image prompt is required." };
  }

  const ai = createStandardGeminiClient(apiKey);
  try {
    const interaction = await (ai.interactions.create as (p: Record<string, unknown>) => Promise<unknown>)({
      model: "gemini-3.1-flash-lite-image",
      input: cleanPrompt,
      response_format: {
        type: "image",
        aspect_ratio: options.aspectRatio || "1:1",
      },
      store: false,
    });
    const imageOut = extractMediaFromInteraction(interaction, "image");
    if (!imageOut?.data) {
      return { ok: false, error: "No image output returned by Gemini." };
    }
    const mime = imageOut.mime_type || "image/png";
    return {
      ok: true,
      mimeType: mime,
      base64Data: imageOut.data,
      dataUrl: `data:${mime};base64,${imageOut.data}`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
