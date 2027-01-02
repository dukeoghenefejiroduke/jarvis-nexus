import {
  Config,
  GROQ_LITE_FALLBACK_MODELS,
  GROQ_VISION_MODEL,
  isValidSecretKey,
  OPENROUTER_FREE_MODELS,
  OPENROUTER_VISION_FREE_MODELS,
} from "./config.js";
import { GeminiProvider, type ImageAttachment } from "./geminiProvider.js";
import {
  GroqProvider,
  OpenAICompatibleProvider,
  type RateLimitAwareError,
} from "./groqProvider.js";

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  name?: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  images?: ImageAttachment[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ModelResponse {
  content: string | null;
  tool_calls: ToolCall[];
  provider_mode: string;
  rate_limited?: boolean;
  retry_after_seconds?: number;
}

export interface BaseModelProvider {
  generate(
    messages: ChatMessage[],
    systemPrompt: string,
    tools?: ToolDefinition[],
    options?: { preferFastLiteModel?: boolean }
  ): Promise<ModelResponse>;
}

export class NebiusProvider implements BaseModelProvider {
  isConfigured(): boolean {
    return isValidSecretKey(Config.NEBIUS_API_KEY);
  }

  async generate(
    messages: ChatMessage[],
    systemPrompt: string,
    tools?: ToolDefinition[]
  ): Promise<ModelResponse> {
    if (!this.isConfigured()) {
      throw new Error("NEBIUS_API_KEY is missing.");
    }
    const cleanBase = Config.NEBIUS_BASE_URL.replace(/\/+$/, "");
    const url = cleanBase.endsWith("/chat/completions")
      ? cleanBase
      : `${cleanBase}/chat/completions`;
    const apiMessages: Array<Record<string, unknown>> = [
      { role: "system", content: systemPrompt },
    ];
    const hasTools = Boolean(tools && tools.length > 0);
    for (const msg of messages) {
      if (!hasTools && msg.role === "tool") {
        apiMessages.push({
          role: "user",
          content: `[Tool output${msg.name ? ` (${msg.name})` : ""}]: ${msg.content || ""}`,
        });
        continue;
      }
      if (!hasTools && msg.role === "assistant" && msg.tool_calls && msg.tool_calls.length > 0) {
        if (msg.content && msg.content.trim()) {
          apiMessages.push({ role: "assistant", content: msg.content });
        }
        continue;
      }
      const m: Record<string, unknown> = {
        role: msg.role,
        content: msg.content || "",
      };
      if (msg.name) m.name = msg.name;
      if (msg.tool_call_id) m.tool_call_id = msg.tool_call_id;
      if (hasTools && msg.tool_calls && msg.tool_calls.length > 0) {
        m.tool_calls = msg.tool_calls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
        }));
      }
      apiMessages.push(m);
    }

    const payload: Record<string, unknown> = {
      model: Config.NEBIUS_MODEL,
      messages: apiMessages,
      temperature: 0.7,
      max_tokens: 4096,
    };
    if (hasTools && tools) {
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

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${Config.NEBIUS_API_KEY}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
    });

    if (!res.ok) throw new Error(`Nebius HTTP ${res.status}`);
    const data = (await res.json()) as {
      choices?: Array<{
        finish_reason?: string | null;
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string | Record<string, unknown> };
          }>;
        };
      }>;
    };
    const choice = data.choices?.[0];
    const message = choice?.message ?? {};
    const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((tc, i) => {
      let args: Record<string, unknown> = {};
      if (typeof tc.function?.arguments === "string") {
        try {
          args = JSON.parse(tc.function.arguments) as Record<string, unknown>;
        } catch {
          args = {};
        }
      } else if (tc.function?.arguments) {
        args = tc.function.arguments;
      }
      return {
        id: tc.id || `call_nebius_${i}`,
        name: tc.function?.name || "",
        arguments: args,
      };
    });

    let normalizedContent =
      typeof message.content === "string" && message.content.trim().length > 0
        ? message.content
        : null;
    if (choice?.finish_reason === "length" && normalizedContent && toolCalls.length === 0) {
      try {
        const contRes = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${Config.NEBIUS_API_KEY}`,
          },
          body: JSON.stringify({
            model: Config.NEBIUS_MODEL,
            messages: [
              ...apiMessages,
              { role: "assistant", content: normalizedContent },
              {
                role: "user",
                content: "Continue directly from where you stopped without repeating earlier text, and finish completely.",
              },
            ],
            temperature: 0.5,
            max_tokens: 2048,
          }),
          signal: AbortSignal.timeout(12000),
        });
        if (contRes.ok) {
          const contData = (await contRes.json()) as {
            choices?: Array<{ message?: { content?: string | null } }>;
          };
          const contText = contData.choices?.[0]?.message?.content?.trim();
          if (contText) normalizedContent = `${normalizedContent.trimEnd()} ${contText}`;
        }
      } catch {
        // Keep initial response if continuation fails
      }
    }
    return {
      content: normalizedContent,
      tool_calls: toolCalls,
      provider_mode: "Active (Nebius Token Factory / NVIDIA Nemotron)",
    };
  }
}

export class RouterModelProvider implements BaseModelProvider {
  private readonly groq: GroqProvider;
  private readonly groqLite: GroqProvider;
  private readonly groqVision: GroqProvider;
  private readonly mistral: OpenAICompatibleProvider;
  private readonly cerebras: OpenAICompatibleProvider;
  private readonly openrouter: OpenAICompatibleProvider;
  private readonly openrouterVision: OpenAICompatibleProvider;
  private readonly gemini: GeminiProvider;
  private readonly nebius: NebiusProvider;

  constructor(deps?: {
    groq?: GroqProvider;
    groqLite?: GroqProvider;
    groqVision?: GroqProvider;
    mistral?: OpenAICompatibleProvider;
    cerebras?: OpenAICompatibleProvider;
    openrouter?: OpenAICompatibleProvider;
    openrouterVision?: OpenAICompatibleProvider;
    gemini?: GeminiProvider;
    nebius?: NebiusProvider;
  }) {
    this.groq = deps?.groq ?? new GroqProvider();
    this.groqLite =
      deps?.groqLite ??
      (deps?.groq
        ? new GroqProvider({
            providerName: "Groq Lite",
            apiKey: "",
            models: [...GROQ_LITE_FALLBACK_MODELS],
          })
        : new GroqProvider({
            providerName: "Groq Lite",
            apiKey: Config.GROQ_API_KEY,
            baseUrl: Config.GROQ_BASE_URL,
            models: [...GROQ_LITE_FALLBACK_MODELS],
            fastFailOnRateLimit: true,
          }));
    this.groqVision =
      deps?.groqVision ??
      (deps?.groq
        ? new GroqProvider({ providerName: "Groq Vision", apiKey: "", models: [Config.GROQ_VISION_MODEL] })
        : new GroqProvider({
            providerName: "Groq Vision",
            apiKey: Config.GROQ_API_KEY,
            baseUrl: Config.GROQ_BASE_URL,
            models: [Config.GROQ_VISION_MODEL || GROQ_VISION_MODEL],
            fastFailOnRateLimit:
              Boolean(deps?.gemini || deps?.openrouterVision) ||
              Boolean(Config.GEMINI_API_KEY || Config.OPENROUTER_API_KEY),
          }));
    this.mistral =
      deps?.mistral ??
      new OpenAICompatibleProvider({
        providerName: "Mistral",
        apiKey: Config.MISTRAL_API_KEY,
        baseUrl: Config.MISTRAL_BASE_URL,
        model: Config.MISTRAL_MODEL,
      });
    this.cerebras =
      deps?.cerebras ??
      new OpenAICompatibleProvider({
        providerName: "Cerebras",
        apiKey: Config.CEREBRAS_API_KEY,
        baseUrl: Config.CEREBRAS_BASE_URL,
        model: Config.CEREBRAS_MODEL,
      });
    this.openrouter =
      deps?.openrouter ??
      new OpenAICompatibleProvider({
        providerName: "OpenRouter",
        apiKey: Config.OPENROUTER_API_KEY,
        baseUrl: Config.OPENROUTER_BASE_URL,
        models: [...OPENROUTER_FREE_MODELS],
        headers: {
          "HTTP-Referer": "https://ai.google.dev",
          "X-Title": "VISION Mindscape",
        },
      });
    this.openrouterVision =
      deps?.openrouterVision ??
      new OpenAICompatibleProvider({
        providerName: "OpenRouter Vision",
        apiKey: Config.OPENROUTER_API_KEY,
        baseUrl: Config.OPENROUTER_BASE_URL,
        models: [...OPENROUTER_VISION_FREE_MODELS],
        headers: {
          "HTTP-Referer": "https://ai.google.dev",
          "X-Title": "VISION Mindscape",
        },
      });
    this.gemini = deps?.gemini ?? new GeminiProvider();
    this.nebius = deps?.nebius ?? new NebiusProvider();
  }

  private hasVisualTurn(messages: ChatMessage[]): boolean {
    return messages.some((m) => Array.isArray(m.images) && m.images.length > 0);
  }

  private isRateLimitErr(err: unknown): { rateLimited: boolean; retryAfterSec: number; message: string } {
    const rErr = err as RateLimitAwareError | undefined;
    const msg = rErr instanceof Error ? rErr.message : String(err);
    const rateLimited = Boolean(
      rErr?.isRateLimit || /429|rate limit|too many requests|quota|resource_exhausted/i.test(msg)
    );
    const retryAfterSec = rErr?.retryAfterSeconds && rErr.retryAfterSeconds > 0 ? rErr.retryAfterSeconds : 45;
    return { rateLimited, retryAfterSec, message: msg };
  }

  async generate(
    messages: ChatMessage[],
    systemPrompt: string,
    tools?: ToolDefinition[],
    options?: { preferFastLiteModel?: boolean }
  ): Promise<ModelResponse> {
    const mode = Config.MODEL_PROVIDER;

    const isVisionTurn = this.hasVisualTurn(messages);
    const cascadeState: {
      lastProviderError: string | null;
      attemptedCloudTiers: number;
      allAttemptedRateLimited: boolean;
      sawPayloadTooLarge: boolean;
      minRetryAfterSec: number;
    } = {
      lastProviderError: null,
      attemptedCloudTiers: 0,
      allAttemptedRateLimited: true,
      sawPayloadTooLarge: false,
      minRetryAfterSec: 0,
    };

    const isPayloadTooLarge = (err: unknown): boolean => {
      const rErr = err as RateLimitAwareError | undefined;
      const msg = err instanceof Error ? err.message : String(err);
      return Boolean(
        rErr?.isPayloadTooLarge ||
          rErr?.statusCode === 413 ||
          /\b413\b|request too large|payload too large|entity too large|maximum context length|context_length_exceeded|tokens per minute|\btpm\b|payload trimmed/i.test(
            msg
          )
      );
    };

    const compactForCascade = (
      msgs: ChatMessage[],
      sys: string | undefined,
      toolsList?: ToolDefinition[]
    ): { messages: ChatMessage[]; systemPrompt: string; tools?: ToolDefinition[] } => {
      const nonSys = msgs.filter((m) => m.role !== "system").slice(-6);
      const compactedMsgs: ChatMessage[] = nonSys.map((m) => ({
        ...m,
        content:
          typeof m.content === "string" && m.content.length > 750
            ? `${m.content.slice(0, 700)}... [compacted]`
            : m.content,
      }));
      while (compactedMsgs.length > 0 && compactedMsgs[0].role === "tool") {
        compactedMsgs.shift();
      }
      const safeSys = String(sys || "");
      const compactedSys =
        safeSys.length > 900 ? `${safeSys.slice(0, 860)}\n[context compacted]` : safeSys;
      const compactedTools =
        toolsList && toolsList.length > 0
          ? toolsList.slice(0, 8).map((t) => ({
              ...t,
              description: t.description.slice(0, 110),
            }))
          : undefined;
      return {
        messages: compactedMsgs.length > 0 ? compactedMsgs : msgs.slice(-2),
        systemPrompt: compactedSys,
        tools: compactedTools,
      };
    };

    const recordTierFailure = (label: string, err: unknown) => {
      cascadeState.attemptedCloudTiers++;
      const info = this.isRateLimitErr(err);
      cascadeState.lastProviderError = `${label}: ${info.message}`;
      if (isPayloadTooLarge(err)) {
        cascadeState.sawPayloadTooLarge = true;
      }
      if (!info.rateLimited) {
        cascadeState.allAttemptedRateLimited = false;
      } else {
        cascadeState.minRetryAfterSec =
          cascadeState.minRetryAfterSec === 0
            ? info.retryAfterSec
            : Math.min(cascadeState.minRetryAfterSec, info.retryAfterSec);
      }
    };

    // Vision / Image Pipeline:
    // 1. Google Gemini (@google/genai multimodal vision) -> 2. Groq Vision -> 3. OpenRouter Vision -> Local luminance-depth extrusion fallback
    if (isVisionTurn || mode === "gemini") {
      const visionTools = tools?.filter((t) => t.name !== "analyze_visual_media");

      if (this.gemini.isConfigured()) {
        try {
          return await this.gemini.generate(messages, systemPrompt, isVisionTurn ? visionTools : tools);
        } catch (err) {
          recordTierFailure("Gemini", err);
        }
      }

      if (isVisionTurn && this.groqVision.isConfigured()) {
        try {
          return await this.groqVision.generate(messages, systemPrompt, visionTools);
        } catch (err) {
          recordTierFailure("Groq Vision", err);
        }
      }

      if (isVisionTurn && this.openrouterVision.isConfigured()) {
        try {
          return await this.openrouterVision.generate(messages, systemPrompt, visionTools);
        } catch (err) {
          recordTierFailure("OpenRouter Vision", err);
        }
      }

      if (isVisionTurn) {
        const allCloudLimited =
          cascadeState.attemptedCloudTiers > 0 && cascadeState.allAttemptedRateLimited;
        const isInvalidKeyErr =
          !cascadeState.attemptedCloudTiers ||
          (!allCloudLimited &&
            /api\s*key|unauthorized|invalid_api_key|\b401\b|\b403\b|missing/i.test(
              cascadeState.lastProviderError || ""
            ));
        let vOfflineReason = "";
        let vNextStep = "";
        let vProviderModeLabel = "";
        let rateLimited = false;
        let retryAfterSeconds: number | undefined;
        if (allCloudLimited) {
          vOfflineReason = "Rate limit / quota exhausted across active vision cloud models (HTTP 429).";
          vNextStep =
            "- Wait a few minutes for the rate-limit cooldown to expire, add a backup API key, or retry shortly.\n" +
            "- Local canvas luminance-depth extrusion and deterministic tools remain operational.";
          vProviderModeLabel = "Rate Limited Fallback (Local Luminance-Depth Extrusion - Vision Rate Limit 429)";
          rateLimited = true;
          retryAfterSeconds = cascadeState.minRetryAfterSec || 45;
        } else if (isInvalidKeyErr) {
          vOfflineReason = `Missing or invalid vision API key (${cascadeState.lastProviderError || "GEMINI_API_KEY not configured"}).`;
          vNextStep =
            "- Set GEMINI_API_KEY in your environment configuration (.env / deployment settings) to enable Google Gemini multimodal vision.\n" +
            "- Local canvas luminance-depth extrusion remains operational offline.";
          vProviderModeLabel = "Local Luminance-Depth Fallback (No Cloud Vision Key)";
        } else {
          vOfflineReason = `Cloud vision endpoint unavailable (${cascadeState.lastProviderError || "unreachable endpoint"}).`;
          vNextStep =
            "- Falling back cleanly to local canvas luminance-depth extrusion for 3D relief projection.\n" +
            "- Verify GEMINI_API_KEY and network connectivity to restore cloud multimodal inspection.";
          vProviderModeLabel = "Local Luminance-Depth Fallback (Cloud Vision Unavailable)";
        }
        return {
          content: `OFFLINE MODE ACTIVE\n\n**Reason**: ${vOfflineReason}\n\n**Next Steps**:\n${vNextStep}\n\n*(Note: Synthetic AI generation is disabled in offline fallback mode to prevent fabricated answers.)*`,
          tool_calls: [],
          provider_mode: vProviderModeLabel,
          ...(rateLimited ? { rate_limited: true, retry_after_seconds: retryAfterSeconds } : {}),
        };
      }
    }

    const buildTextOfflineFallback = (): ModelResponse => {
      const allCloudLimited =
        cascadeState.attemptedCloudTiers > 0 && cascadeState.allAttemptedRateLimited;
      const hasInvalidKeyErr =
        cascadeState.attemptedCloudTiers > 0 &&
        !allCloudLimited &&
        /api\s*key|unauthorized|invalid_api_key|\b401\b|\b403\b|missing/i.test(
          cascadeState.lastProviderError || ""
        );
      const isPayloadOrTpmCap =
        cascadeState.sawPayloadTooLarge &&
        !hasInvalidKeyErr &&
        !/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|network/i.test(
          cascadeState.lastProviderError || ""
        );

      const lastMsg = messages[messages.length - 1];
      let toolSummary = "";
      if (lastMsg?.role === "tool" && lastMsg.content) {
        try {
          const parsed = JSON.parse(lastMsg.content) as Record<string, unknown>;
          toolSummary = String(
            parsed.summary || parsed.message || parsed.result || parsed.formatted || ""
          ).trim();
        } catch {
          toolSummary = String(lastMsg.content).trim().slice(0, 600);
        }
      }

      if (isPayloadOrTpmCap) {
        const cleanBody =
          toolSummary ||
          "Request context exceeded active cloud payload/TPM limits even after compaction. Older conversation history has been trimmed—send a concise follow-up or **\"CONTINUE\"** to proceed.";
        return {
          content: toolSummary
            ? cleanBody
            : `**V.I.S.I.O.N. Context-Compacted Response:** ${cleanBody}`,
          tool_calls: [],
          provider_mode: "Offline Fallback (Context-Compacted Local Recovery — Payload/TPM Guard)",
        };
      }

      let offlineReason = "";
      let nextStep = "";
      let providerModeLabel = "";
      let rateLimited = false;
      let retryAfterSeconds: number | undefined;

      if (cascadeState.attemptedCloudTiers === 0 || hasInvalidKeyErr) {
        offlineReason = hasInvalidKeyErr
          ? `Missing or invalid API key (${cascadeState.lastProviderError}).`
          : "Missing or invalid API key (GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY).";
        nextStep =
          "Update GEMINI_API_KEY / GROQ_API_KEY (.env / deployment) and restart, or use local workspace data and deterministic tools.";
        providerModeLabel = "Offline Fallback (OFFLINE MODE ACTIVE - Missing API Key)";
      } else if (allCloudLimited) {
        offlineReason = "Rate limit / quota exhausted across active cloud models (HTTP 429).";
        nextStep =
          "Wait for the rate-limit cooldown to expire, add a backup key, retry shortly, or use local workspace data.";
        providerModeLabel = `Rate Limited Fallback (OFFLINE MODE ACTIVE - 429 Rate Limit / Quota Exhausted; retry in ~${cascadeState.minRetryAfterSec || 45}s)`;
        rateLimited = true;
        retryAfterSeconds = cascadeState.minRetryAfterSec || 45;
      } else {
        offlineReason = `Network or connection failure (${cascadeState.lastProviderError || "unknown error"}).`;
        nextStep =
          "Check device network connectivity, switch between Wi-Fi and mobile data, wait a moment and retry, or rely on local/saved offline data.";
        providerModeLabel = "Offline Fallback (OFFLINE MODE ACTIVE - Network Failure)";
      }

      const spUpper = systemPrompt.toUpperCase();
      const modeTag = spUpper.includes("WHITE VISION ANALYTICAL MODE")
        ? " [WHITE VISION // LOGIC SYNTHESIS]"
        : spUpper.includes("YOU ARE N.A.T.A.L.I.E.")
          ? " (N.A.T.A.L.I.E. Holographic Co-Pilot Offline)"
          : "";

      const banner =
        `OFFLINE MODE ACTIVE${modeTag}\n\n` +
        `**Reason**: ${offlineReason}\n\n` +
        `**Next Steps**: ${nextStep}\n\n` +
        `*(No fabricated AI answer generated.)*`;

      return {
        content: toolSummary ? `${banner}\n\n${toolSummary}` : banner,
        tool_calls: [],
        provider_mode: providerModeLabel,
        ...(rateLimited ? { rate_limited: true, retry_after_seconds: retryAfterSeconds } : {}),
      };
    };

    // Explicit single provider mode selection
    if (mode === "groq" && this.groq.isConfigured()) {
      try {
        return await this.groq.generate(messages, systemPrompt, tools, options);
      } catch (err) {
        recordTierFailure("Groq", err);
        if (isPayloadTooLarge(err) && this.groqLite.isConfigured()) {
          try {
            const compacted = compactForCascade(messages, systemPrompt, tools);
            return await this.groqLite.generate(
              compacted.messages,
              compacted.systemPrompt,
              undefined,
              options
            );
          } catch (liteErr) {
            recordTierFailure("Groq Lite", liteErr);
          }
        }
        return buildTextOfflineFallback();
      }
    }
    if (mode === "mistral" && this.mistral.isConfigured()) {
      try {
        return await this.mistral.generate(messages, systemPrompt, tools);
      } catch (err) {
        recordTierFailure("Mistral", err);
        return buildTextOfflineFallback();
      }
    }
    if (mode === "cerebras" && this.cerebras.isConfigured()) {
      try {
        return await this.cerebras.generate(messages, systemPrompt, tools);
      } catch (err) {
        recordTierFailure("Cerebras", err);
        return buildTextOfflineFallback();
      }
    }
    if (mode === "openrouter" && this.openrouter.isConfigured()) {
      try {
        return await this.openrouter.generate(messages, systemPrompt, tools);
      } catch (err) {
        recordTierFailure("OpenRouter", err);
        return buildTextOfflineFallback();
      }
    }
    if (mode === "nebius" && this.nebius.isConfigured()) {
      try {
        return await this.nebius.generate(messages, systemPrompt, tools);
      } catch (err) {
        recordTierFailure("Nebius", err);
        return buildTextOfflineFallback();
      }
    }

    // Free-Tier Chat/Tool Cascade:
    // Groq (4 models) -> Gemini Flash -> OpenRouter Free (openrouter/free) -> Groq Lite -> Mistral -> Cerebras -> Nebius
    const candidateChain: Array<{ name: string; provider: BaseModelProvider }> = [
      { name: "Groq", provider: this.groq },
      { name: "Gemini", provider: this.gemini },
      { name: "OpenRouter", provider: this.openrouter },
      { name: "Groq Lite", provider: this.groqLite },
      { name: "Mistral", provider: this.mistral },
      { name: "Cerebras", provider: this.cerebras },
      { name: "Nebius", provider: this.nebius },
    ];

    let activeMsgs = messages;
    let activeSys = systemPrompt;
    let activeTools = tools;

    for (const cand of candidateChain) {
      if (
        "isConfigured" in cand.provider &&
        typeof (cand.provider as { isConfigured?: () => boolean }).isConfigured ===
          "function"
      ) {
        if (!(cand.provider as { isConfigured: () => boolean }).isConfigured()) {
          continue;
        }
      }
      try {
        const out = await cand.provider.generate(activeMsgs, activeSys, activeTools, options);
        const hasText = typeof out.content === "string" && out.content.trim().length > 0;
        const hasCalls = Array.isArray(out.tool_calls) && out.tool_calls.length > 0;
        if (!hasText && !hasCalls) {
          recordTierFailure(cand.name, new Error(`${cand.name} returned empty output`));
          continue;
        }
        return out;
      } catch (err) {
        recordTierFailure(cand.name, err);
        if (isPayloadTooLarge(err)) {
          const compacted = compactForCascade(activeMsgs, activeSys, activeTools);
          activeMsgs = compacted.messages;
          activeSys = compacted.systemPrompt;
          activeTools = cand.name === "Groq Lite" ? undefined : compacted.tools;
        }
      }
    }

    return buildTextOfflineFallback();
  }
}

export function getModelProvider(_providerName?: string): BaseModelProvider {
  return new RouterModelProvider();
}
