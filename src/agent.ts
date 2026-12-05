import { ContextManager } from "./context.js";
import { type ImageAttachment } from "./geminiProvider.js";
import {
  MINDSCAPE_AGENTS,
  type MindscapeAgentId,
  MindscapeService,
} from "./mindscape.js";
import { BaseModelProvider, ChatMessage, getModelProvider } from "./models.js";
import { ToolRegistry } from "./tools.js";

const DEFAULT_TOOL_INSTRUCTIONS =
  " You have access to executable tools for calculations, persistent memory, file inspection, " +
  "CSV and JSON analysis, task management, skill discovery, project context, Qloo cultural intelligence, " +
  "AES-256-GCM encryption & secret audits, game-theory & Monte Carlo simulation, store defragmentation, " +
  "virtual kinematics & crash watchdog recovery, adversarial red-team audits, HUD briefs, snapshots/rollback, " +
  "SSRF-safe web extraction, procedural 3D scripts, and self-healing sandbox loops. " +
  "IMPORTANT TOOL RULES: When a request requires a calculation, call calculator. " +
  "When asked to inspect a CSV file, call inspect_csv. When asked to inspect a JSON file, call inspect_json. " +
  "When asked to create or list tasks, call create_task or list_tasks. When asked what skills are available, call list_skills. " +
  "When asked for cultural recommendations/trends, call qloo_trending, qloo_recommend, qloo_geographic, or qloo_compare. " +
  "Use the exact tool names provided in the available tool definitions; never invent tool names. " +
  "Use tool results as the source of truth. Format structured tabular listings (tasks, files, skills, memories, context) " +
  "as clean Markdown tables. Never claim an action succeeded unless the tool result confirms success.";

const AGENT_ALIASES: Record<string, MindscapeAgentId> = {
  vision: "vision",
  jarvis: "jarvis",
  friday: "friday",
  edith: "edith",
  u: "u",
  dume: "dume",
  "dum-e": "dume",
  dum_e: "dume",
  ultron: "ultron",
  jocasta: "jocasta",
  karen: "karen",
  veronica: "veronica",
};

export function resolveMindscapeRoute(
  userMessage: string,
  hasImages: boolean,
  explicitAgent?: string
): { primary: MindscapeAgentId; pipeline: MindscapeAgentId[] } {
  const overrideLower = (explicitAgent || "")
    .toLowerCase()
    .replace(/^@/, "")
    .trim();
  if (overrideLower && overrideLower !== "auto" && AGENT_ALIASES[overrideLower]) {
    const id = AGENT_ALIASES[overrideLower];
    return { primary: id, pipeline: [id] };
  }

  // Multi-@agent chained summoning in prompt text (preserves order, deduplicated)
  const mentionMatches = Array.from(userMessage.matchAll(/@([a-zA-Z0-9_-]+)/g));
  const mentionedIds: MindscapeAgentId[] = [];
  for (const m of mentionMatches) {
    const key = m[1].toLowerCase();
    if (AGENT_ALIASES[key] && !mentionedIds.includes(AGENT_ALIASES[key])) {
      mentionedIds.push(AGENT_ALIASES[key]);
    }
  }
  if (mentionedIds.length > 0) {
    return { primary: mentionedIds[0], pipeline: mentionedIds };
  }

  const lower = userMessage.toLowerCase();

  if (
    hasImages ||
    lower.includes("camera") ||
    lower.includes("screenshot") ||
    lower.includes("screen capture") ||
    lower.includes("analyze frame") ||
    lower.includes("visual")
  ) {
    return { primary: "u", pipeline: ["u", "karen"] };
  }

  if (
    lower.includes("self-heal") ||
    lower.includes("self heal") ||
    lower.includes("heal script")
  ) {
    return { primary: "veronica", pipeline: ["veronica", "u", "ultron"] };
  }

  if (
    lower.includes("full security audit") ||
    lower.includes("full mindscape")
  ) {
    return { primary: "vision", pipeline: ["veronica", "ultron", "jarvis"] };
  }

  if (
    lower.includes("red team") ||
    lower.includes("red-team") ||
    lower.includes("critique") ||
    lower.includes("vulnerability")
  ) {
    return { primary: "ultron", pipeline: ["ultron"] };
  }

  if (
    lower.includes("encrypt") ||
    lower.includes("decrypt") ||
    lower.includes("vault") ||
    lower.includes("leak") ||
    lower.includes("secret audit") ||
    lower.includes("housekeeping")
  ) {
    return { primary: "jarvis", pipeline: ["jarvis"] };
  }

  if (
    lower.includes("payoff") ||
    lower.includes("nash") ||
    lower.includes("game theory") ||
    lower.includes("monte carlo") ||
    lower.includes("what-if") ||
    lower.includes("simulate risk")
  ) {
    return { primary: "edith", pipeline: ["edith"] };
  }

  if (
    lower.includes("defrag") ||
    lower.includes("vacuum") ||
    lower.includes("stack trace") ||
    lower.includes("integrity")
  ) {
    return { primary: "u", pipeline: ["u"] };
  }

  if (
    lower.includes("watchdog") ||
    lower.includes("fire suppression") ||
    lower.includes("kinematics") ||
    lower.includes("trajectory")
  ) {
    return { primary: "dume", pipeline: ["dume"] };
  }

  if (
    lower.includes("cognitive load") ||
    lower.includes("user profile") ||
    lower.includes("pacing") ||
    lower.includes("preference")
  ) {
    return { primary: "jocasta", pipeline: ["jocasta"] };
  }

  if (
    lower.includes("hud brief") ||
    lower.includes("tldr") ||
    lower.includes("one-step")
  ) {
    return { primary: "karen", pipeline: ["karen"] };
  }

  if (
    lower.includes("snapshot") ||
    lower.includes("rollback") ||
    lower.includes("quarantine") ||
    lower.includes("sandbox")
  ) {
    return { primary: "veronica", pipeline: ["veronica"] };
  }

  if (
    lower.includes("task") ||
    lower.includes("plan") ||
    lower.includes("joke") ||
    lower.includes("brief")
  ) {
    return { primary: "friday", pipeline: ["vision", "friday"] };
  }

  return { primary: "vision", pipeline: ["vision"] };
}

export function getPersonaPrompt(persona: string): string {
  const pLower = (persona || "default").toLowerCase().replace(/^@/, "");
  if (AGENT_ALIASES[pLower]) {
    return (
      MINDSCAPE_AGENTS[AGENT_ALIASES[pLower]].personaPrompt +
      DEFAULT_TOOL_INSTRUCTIONS
    );
  }
  let base =
    "You are V.I.S.I.O.N., Core Orchestrator of the JARVIS Nexus Mindscape multi-agent AI assistant.";
  if (pLower.includes("codearchitect")) {
    base =
      "You are JARVIS Nexus @CodeArchitect, an expert software architecture and code review AI assistant.";
  } else if (pLower.includes("datascientist")) {
    base =
      "You are JARVIS Nexus @DataScientist, an expert data analysis and CSV statistical intelligence assistant.";
  } else if (pLower.includes("devopsengineer")) {
    base =
      "You are JARVIS Nexus @DevOpsEngineer, an expert deployment, security hardening, and task automation assistant.";
  }
  return base + DEFAULT_TOOL_INSTRUCTIONS;
}

export interface AgentHandoffRecord {
  agentId: MindscapeAgentId;
  codename: string;
  designation: string;
  toolsUsed: string[];
  summary: string;
}

export class Agent {
  private systemPrompt: string;
  private messages: ChatMessage[] = [];
  private lastToolsUsed: string[] = [];
  private activeAgent: MindscapeAgentId = "vision";
  private lastPipeline: MindscapeAgentId[] = ["vision"];
  private lastHandoffs: AgentHandoffRecord[] = [];
  private lastProviderMode = "Active (Offline Mock Simulation)";
  private lastInferenceLatencyMs = 0;

  constructor(
    private modelProvider: BaseModelProvider = getModelProvider(),
    private toolRegistry: ToolRegistry,
    private contextManager: ContextManager,
    systemPrompt?: string,
    private maxIterations = 10,
    private mindscape?: MindscapeService
  ) {
    this.systemPrompt = systemPrompt || getPersonaPrompt("default");
    this.mindscape = mindscape ?? toolRegistry.mindscape;
  }

  setSystemPrompt(prompt: string): void {
    this.systemPrompt = prompt;
  }

  getLastToolsUsed(): string[] {
    return this.lastToolsUsed;
  }

  getActiveAgent(): MindscapeAgentId {
    return this.activeAgent;
  }

  getLastPipeline(): MindscapeAgentId[] {
    return this.lastPipeline;
  }

  getLastHandoffs(): AgentHandoffRecord[] {
    return this.lastHandoffs;
  }

  getLastProviderMode(): string {
    return this.lastProviderMode;
  }

  getLastInferenceLatencyMs(): number {
    return this.lastInferenceLatencyMs;
  }

  clearHistory(): void {
    this.messages = [];
  }

  private async runStage(
    stageAgentId: MindscapeAgentId,
    stageMessage: string,
    pipelineCodenameChain: string,
    personaOption: string | undefined,
    explicitAgent: string | undefined,
    images?: ImageAttachment[],
    maxStageIters?: number
  ): Promise<{ content: string; toolsUsed: string[] }> {
    const agentMeta = MINDSCAPE_AGENTS[stageAgentId];
    const profile = this.mindscape?.getUserProfile();
    const calibrationNote = profile
      ? ` User Calibration (J.O.C.A.S.T.A.): depth=${profile.response_depth}, pacing=${profile.pacing}, cognitive_load=${profile.cognitive_load}, tone=${profile.preferred_tone}.`
      : "";

    const basePrompt =
      personaOption && personaOption !== "default" && !explicitAgent
        ? getPersonaPrompt(personaOption)
        : agentMeta.personaPrompt + DEFAULT_TOOL_INSTRUCTIONS;

    const effectiveSystemPrompt =
      basePrompt +
      calibrationNote +
      ` Active Mindscape Pipeline: ${pipelineCodenameChain}.`;

    const hasStageImages = Boolean(images && images.length > 0);
    const msgObj: ChatMessage = {
      role: "user",
      content: stageMessage,
      ...(hasStageImages ? { images } : {}),
    };
    this.messages.push(msgObj);

    const stageTools: string[] = [];
    const toolDefs = this.toolRegistry.getDefinitions();
    const limit = maxStageIters ?? this.maxIterations;
    let iteration = 0;

    while (iteration < limit) {
      iteration++;
      const activeMessages = this.contextManager.trimHistory(this.messages);
      const response = await this.modelProvider.generate(
        activeMessages,
        effectiveSystemPrompt || this.systemPrompt,
        toolDefs
      );
      this.lastProviderMode = response.provider_mode || this.lastProviderMode;

      if (hasStageImages) {
        this.mindscape?.watchdog.recordSuccess("vision_router");
      }
      this.mindscape?.watchdog.recordSuccess("agent_loop");

      if (response.tool_calls && response.tool_calls.length > 0) {
        this.messages.push({
          role: "assistant",
          content: "",
          tool_calls: response.tool_calls,
        });

        for (const tc of response.tool_calls) {
          stageTools.push(tc.name);
          this.lastToolsUsed.push(tc.name);
          let toolResult: unknown;
          try {
            toolResult = await this.toolRegistry.execute(
              tc.name,
              tc.arguments || {}
            );
          } catch (err) {
            toolResult = {
              error: err instanceof Error ? err.message : String(err),
              correction_hint:
                "Please adjust arguments and retry with valid parameters.",
            };
          }

          this.messages.push({
            role: "tool",
            name: tc.name,
            content: JSON.stringify(toolResult),
            tool_call_id: tc.id,
          });
        }
        continue;
      }

      const finalContent =
        response.content || "I have completed this pipeline stage.";
      this.messages.push({ role: "assistant", content: finalContent });
      return { content: finalContent, toolsUsed: stageTools };
    }

    const fallback =
      "Reached maximum reasoning iterations for this pipeline stage.";
    this.messages.push({ role: "assistant", content: fallback });
    return { content: fallback, toolsUsed: stageTools };
  }

  async chat(
    userMessage: string,
    options?: {
      agent?: string;
      persona?: string;
      images?: ImageAttachment[];
    }
  ): Promise<string> {
    const hasImages = Boolean(options?.images && options.images.length > 0);
    const route = resolveMindscapeRoute(
      userMessage,
      hasImages,
      options?.agent
    );
    this.activeAgent = route.primary;
    this.lastPipeline = route.pipeline;
    this.lastToolsUsed = [];
    this.lastHandoffs = [];

    const startedAt = Date.now();
    const pipelineChainStr = route.pipeline
      .map((id) => MINDSCAPE_AGENTS[id].codename)
      .join(" -> ");

    try {
      if (route.pipeline.length === 1) {
        const res = await this.runStage(
          route.pipeline[0],
          userMessage,
          pipelineChainStr,
          options?.persona,
          options?.agent,
          options?.images,
          this.maxIterations
        );
        const meta = MINDSCAPE_AGENTS[route.pipeline[0]];
        this.lastHandoffs = [
          {
            agentId: meta.id,
            codename: meta.codename,
            designation: meta.designation,
            toolsUsed: res.toolsUsed,
            summary: res.content,
          },
        ];
        this.lastInferenceLatencyMs = Date.now() - startedAt;
        return res.content;
      }

      // Sequential multi-agent handoff chain in one turn
      const sections: string[] = [];
      let priorSummary = "";
      for (let idx = 0; idx < route.pipeline.length; idx++) {
        const stageId = route.pipeline[idx];
        const stageMeta = MINDSCAPE_AGENTS[stageId];
        const stagePrompt =
          idx === 0
            ? userMessage
            : `Handoff stage ${idx + 1}/${route.pipeline.length} for ${stageMeta.codename} (${stageMeta.title}). Original operator request: "${userMessage}". Prior ${MINDSCAPE_AGENTS[route.pipeline[idx - 1]].codename} output:\n${priorSummary}\n\nProvide ${stageMeta.codename}'s concise specialized follow-up.`;

        const stageRes = await this.runStage(
          stageId,
          stagePrompt,
          pipelineChainStr,
          options?.persona,
          stageId,
          idx === 0 ? options?.images : undefined,
          Math.min(this.maxIterations, 5)
        );
        priorSummary = stageRes.content;
        this.lastHandoffs.push({
          agentId: stageMeta.id,
          codename: stageMeta.codename,
          designation: stageMeta.designation,
          toolsUsed: stageRes.toolsUsed,
          summary: stageRes.content,
        });
        sections.push(`### ${stageMeta.codename} — ${stageMeta.title}\n${stageRes.content}`);
      }

      // Active visual badge shifts to the final responding entity in the chain
      this.activeAgent = route.pipeline[route.pipeline.length - 1];
      this.lastInferenceLatencyMs = Date.now() - startedAt;
      return sections.join("\n\n");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.mindscape?.watchdog.recordFailure("agent_loop", msg);
      const errorMsg = `An error occurred while processing your request: ${msg}`;
      this.messages.push({ role: "assistant", content: errorMsg });
      this.lastInferenceLatencyMs = Date.now() - startedAt;
      return errorMsg;
    }
  }
}
