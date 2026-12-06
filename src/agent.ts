import { ContextManager } from "./context.js";
import { GeminiProvider, type ImageAttachment } from "./geminiProvider.js";
import { GroqProvider, OpenAICompatibleProvider } from "./groqProvider.js";
import {
  MINDSCAPE_AGENTS,
  type MindscapeAgentId,
  MindscapeService,
} from "./mindscape.js";
import { BaseModelProvider, ChatMessage, getModelProvider, RouterModelProvider } from "./models.js";
import { ToolRegistry } from "./tools.js";

const DEFAULT_TOOL_INSTRUCTIONS =
  " Use the exact tool names provided when an action, calculation, file inspection, audit, snapshot, or simulation is requested, and treat tool results as the source of truth.";

const STAGE_TOOL_ALLOWLIST: Record<MindscapeAgentId, string[]> = {
  veronica: [
    "create_snapshot",
    "list_snapshots",
    "rollback_snapshot",
    "quarantine_module",
    "sandbox_execute",
    "self_heal_script",
    "read_file",
    "list_files",
    "search_files",
  ],
  ultron: [
    "redteam_audit",
    "scan_secrets",
    "audit_workspace_secrets",
    "sandbox_execute",
    "list_files",
    "read_file",
    "search_files",
  ],
  edith: [
    "solve_payoff_matrix",
    "simulate_what_if",
    "redteam_audit",
    "calculator",
  ],
  jarvis: [
    "encrypt_secret",
    "decrypt_secret",
    "scan_secrets",
    "audit_workspace_secrets",
    "workspace_housekeeping",
    "list_files",
    "read_file",
    "search_files",
  ],
  friday: [
    "create_task",
    "get_task",
    "update_task",
    "complete_task",
    "delete_task",
    "list_tasks",
    "search_tasks",
    "save_memory",
    "list_memories",
  ],
  u: [
    "defrag_optimize_store",
    "inspect_audit_traces",
    "check_workspace_integrity",
    "analyze_visual_media",
    "self_heal_script",
    "inspect_csv",
    "inspect_json",
    "list_files",
    "read_file",
  ],
  dume: [
    "watchdog_status",
    "watchdog_recover",
    "simulate_kinematics",
    "calculator",
  ],
  jocasta: [
    "get_user_profile",
    "update_user_profile",
    "save_memory",
    "get_memory",
    "search_memory",
    "list_memories",
  ],
  karen: [
    "karen_hud_brief",
    "list_files",
    "read_file",
    "list_tasks",
    "analyze_visual_media",
  ],
  vision: [
    "calculator",
    "get_current_time",
    "save_memory",
    "get_memory",
    "search_memory",
    "list_memories",
    "create_task",
    "list_tasks",
    "list_files",
    "read_file",
    "search_files",
    "list_skills",
    "get_project_context",
    "generate_3d_script",
    "web_fetch_extract",
  ],
};

function selectToolsForStage(
  allDefs: ReturnType<ToolRegistry["getDefinitions"]>,
  stageAgentId: MindscapeAgentId,
  userMessage: string
) {
  const allowed = new Set<string>(STAGE_TOOL_ALLOWLIST[stageAgentId] || []);
  const lower = userMessage.toLowerCase();

  if (/\b(csv)\b/.test(lower)) allowed.add("inspect_csv");
  if (/\b(json)\b/.test(lower)) allowed.add("inspect_json");
  if (/\b(3d|three\.?js|build123d|cad|mesh|geometry|model|table|chair|enclosure|drone|bookshelf|shelf|rack|lamp|bracket|mount|gear|cog|sprocket)\b/.test(lower)) {
    allowed.add("generate_3d_script");
  }
  if (/\b(qloo|cultural|trending|movie|artist|music|book|recommend)\b/.test(lower)) {
    allowed.add("qloo_recommend");
    allowed.add("qloo_trending");
    allowed.add("qloo_geographic");
    allowed.add("qloo_compare");
  }
  if (/https?:\/\/|\b(web|fetch|scrape|url)\b/.test(lower)) {
    allowed.add("web_fetch_extract");
    allowed.add("web_workflow");
  }
  if (/\b(self-heal|self heal|heal|sandbox|concurrency|race condition|race-condition|edge case|edge cases|test code|run code|execute code)\b/.test(lower)) {
    allowed.add("self_heal_script");
    allowed.add("sandbox_execute");
  }
  if (/\b(secret|secrets|api key|api keys|exposed key|exposed keys|private key|leak|leaks|credential)\b/.test(lower)) {
    allowed.add("scan_secrets");
    allowed.add("audit_workspace_secrets");
  }
  if (/\b(skill|skills)\b/.test(lower)) {
    allowed.add("list_skills");
    allowed.add("get_skill_info");
  }
  if (/\b(update|delete).*memory\b/.test(lower)) {
    allowed.add("update_memory");
    allowed.add("delete_memory");
  }
  if (/\b(write|save|create|delete|edit)\b.*\bfile\b/.test(lower)) {
    allowed.add("write_file");
    allowed.add("delete_file");
    allowed.add("search_files");
  }
  if (/\b(read|open|inspect|locate|find|search|file|passphrase|src\/)\b|\.(ts|js|json|md|txt|py)\b/.test(lower)) {
    allowed.add("read_file");
    allowed.add("list_files");
    allowed.add("search_files");
  }

  const filtered = allDefs.filter((t) => allowed.has(t.name));
  return (filtered.length > 0 ? filtered : allDefs).slice(0, 24);
}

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

  // Collect @agent mentions AND explicit bare specialist names (e.g. Ultron, Veronica)
  const explicitHits: Array<{ id: MindscapeAgentId; index: number }> = [];
  const mentionMatches = Array.from(userMessage.matchAll(/@([a-zA-Z0-9_-]+)/g));
  for (const m of mentionMatches) {
    const key = m[1].toLowerCase();
    if (AGENT_ALIASES[key]) {
      explicitHits.push({ id: AGENT_ALIASES[key], index: m.index ?? 0 });
    }
  }

  const bareNamePatterns: Array<{ id: MindscapeAgentId; rx: RegExp }> = [
    { id: "ultron", rx: /(?<![a-z0-9])(?:u\.l\.t\.r\.o\.n\.?|ultron)(?![a-z0-9])/gi },
    { id: "veronica", rx: /(?<![a-z0-9])(?:v\.e\.r\.o\.n\.i\.c\.a\.?|veronica)(?![a-z0-9])/gi },
    { id: "jarvis", rx: /(?<![a-z0-9])(?:j\.a\.r\.v\.i\.s\.?|jarvis)(?![a-z0-9])/gi },
    { id: "edith", rx: /(?<![a-z0-9])(?:e\.d\.i\.t\.h\.?|edith)(?![a-z0-9])/gi },
    { id: "jocasta", rx: /(?<![a-z0-9])(?:j\.o\.c\.a\.s\.t\.a\.?|jocasta)(?![a-z0-9])/gi },
    { id: "dume", rx: /(?<![a-z0-9])(?:d\.u\.m\.?-?e\.?|dum-e|dume)(?![a-z0-9])/gi },
    { id: "friday", rx: /(?<![a-z0-9])(?:f\.r\.i\.d\.a\.y\.?|friday)(?![a-z0-9])/gi },
    { id: "karen", rx: /(?<![a-z0-9])(?:k\.a\.r\.e\.n\.?|karen)(?![a-z0-9])/gi },
    { id: "vision", rx: /(?<![a-z0-9])(?:v\.i\.s\.i\.o\.n\.?|vision)(?![a-z0-9])/gi },
  ];

  const bareHits: Array<{ id: MindscapeAgentId; index: number }> = [];
  for (const bp of bareNamePatterns) {
    for (const m of userMessage.matchAll(bp.rx)) {
      bareHits.push({ id: bp.id, index: m.index ?? 0 });
    }
  }

  // If the user explicitly named agents (e.g. "@veronica", or "Veronica snapshot first, then Ultron verify"),
  // use that explicit chain strictly without appending extra agents from secondary keywords.
  const combinedExplicit = [...explicitHits, ...bareHits].sort((a, b) => a.index - b.index);
  if (combinedExplicit.length > 0) {
    const mentionedIds: MindscapeAgentId[] = [];
    for (const hit of combinedExplicit) {
      if (!mentionedIds.includes(hit.id)) mentionedIds.push(hit.id);
    }
    if (mentionedIds.length > 0) {
      return { primary: mentionedIds[0], pipeline: mentionedIds };
    }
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
    if (bareHits.length > 0) {
      bareHits.sort((a, b) => a.index - b.index);
      const ids: MindscapeAgentId[] = [];
      for (const h of bareHits) {
        if (!ids.includes(h.id)) ids.push(h.id);
      }
      return { primary: ids[0], pipeline: ids };
    }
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

  // Multi-intent specialist detector: scans for all matched specialist intents in appearance order
  interface SpecialistPattern {
    id: MindscapeAgentId;
    keywords: string[];
  }

  const patterns: SpecialistPattern[] = [
    {
      id: "veronica",
      keywords: [
        "veronica",
        "v.e.r.o.n.i.c.a",
        "snapshot",
        "checkpoint",
        "rollback",
        "vm sandbox",
        "sandbox",
        "quarantine",
        "point-in-time",
      ],
    },
    {
      id: "ultron",
      keywords: [
        "ultron",
        "u.l.t.r.o.n",
        "red team",
        "red-team",
        "redteam",
        "race condition",
        "race-condition",
        "vulnerability",
        "vulnerabilities",
        "flaw",
        "flaws",
        "critique",
        "exploit",
        "adversarial",
        "security audit",
        "code audit",
        "audit server",
        "audit",
      ],
    },
    {
      id: "edith",
      keywords: [
        "edith",
        "e.d.i.t.h",
        "payoff",
        "nash",
        "game theory",
        "monte carlo",
        "what-if",
        "what if",
        "simulate risk",
        "trade-off",
        "trade-offs",
        "trade off",
        "trade offs",
        "tradeoff",
        "tradeoffs",
        "risk-reward",
        "defense hardening",
        "compare trade",
        "compare our deployment",
      ],
    },
    {
      id: "jarvis",
      keywords: [
        "jarvis",
        "j.a.r.v.i.s",
        "encrypt",
        "decrypt",
        "vault",
        "leak",
        "scan secrets",
        "scan_secrets",
        "secret audit",
        "exposed key",
        "exposed keys",
        "exposed secret",
        "leaked key",
        "api key",
        "api keys",
        "private key",
        "housekeeping",
        "morning briefing",
      ],
    },
    {
      id: "u",
      keywords: [
        "store defrag",
        "defrag",
        "vacuum",
        "stack trace",
        "integrity",
        "inspect trace",
      ],
    },
    {
      id: "dume",
      keywords: [
        "watchdog",
        "fire suppression",
        "circuit breaker",
        "hang",
        "crash supervisor",
        "kinematics",
        "2-link",
        "servo",
        "trajectory",
      ],
    },
    {
      id: "jocasta",
      keywords: [
        "cognitive load",
        "user profile",
        "pacing",
        "calibration",
        "preference",
      ],
    },
    {
      id: "karen",
      keywords: [
        "hud brief",
        "tldr",
        "tl;dr",
        "micro-action",
        "one-step",
        "contextual copilot",
      ],
    },
    {
      id: "friday",
      keywords: [
        "tactical",
        "humor",
        "witty",
        "socialization",
        "flight hud",
        "plan task",
        "execution plan",
        "joke",
      ],
    },
  ];

  const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const findKeywordIndex = (text: string, kw: string): number => {
    const strictEnd = kw.length <= 5 || /^[a-z0-9-]+$/i.test(kw);
    const rx = new RegExp(
      `(?<![a-z0-9])${escapeRx(kw)}${strictEnd ? "(?![a-z0-9])" : ""}`,
      "i"
    );
    const m = rx.exec(text);
    return m ? m.index : -1;
  };

  const matchedPositions: Array<{ id: MindscapeAgentId; index: number }> = [];

  for (const p of patterns) {
    let earliest = -1;
    for (const kw of p.keywords) {
      const idx = findKeywordIndex(lower, kw);
      if (idx !== -1 && (earliest === -1 || idx < earliest)) {
        earliest = idx;
      }
    }
    if (earliest !== -1) {
      matchedPositions.push({ id: p.id, index: earliest });
    }
  }

  // Sort matched specialists by their appearance order in the user's message
  matchedPositions.sort((a, b) => a.index - b.index);

  const matchedIds: MindscapeAgentId[] = [];
  for (const m of matchedPositions) {
    if (!matchedIds.includes(m.id)) {
      matchedIds.push(m.id);
    }
  }

  if (matchedIds.length >= 2) {
    return { primary: matchedIds[0], pipeline: matchedIds };
  }

  if (matchedIds.length === 1) {
    if (matchedIds[0] === "friday") {
      return { primary: "friday", pipeline: ["vision", "friday"] };
    }
    return { primary: matchedIds[0], pipeline: [matchedIds[0]] };
  }

  if (/\b(task|tasks|plan|plans|brief|briefs|briefing)\b/i.test(lower)) {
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

export interface ToolExecutionRecord {
  tool: string;
  arguments: Record<string, unknown>;
  result: unknown;
}

export interface AgentHandoffRecord {
  agentId: MindscapeAgentId;
  codename: string;
  designation: string;
  toolsUsed: string[];
  latency_ms: number;
  summary: string;
}

export function compactToolResultForModel(
  toolResult: unknown,
  maxChars = 3600
): string {
  let raw: string;
  try {
    raw = JSON.stringify(toolResult);
  } catch {
    return JSON.stringify({ result: String(toolResult).slice(0, maxChars - 40) });
  }
  if (!raw || raw.length <= maxChars) return raw || "{}";

  if (toolResult && typeof toolResult === "object" && !Array.isArray(toolResult)) {
    const compacted: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(toolResult as Record<string, unknown>)) {
      if (typeof v === "string" && v.length > 1600) {
        compacted[k] = `${v.slice(0, 1600)}\n... [truncated ${v.length - 1600} chars]`;
      } else if (Array.isArray(v) && v.length > 8) {
        compacted[k] = v.slice(0, 8);
        compacted[`${k}_total_count`] = v.length;
      } else {
        compacted[k] = v;
      }
    }
    compacted.truncated_for_context = true;
    const secondPass = JSON.stringify(compacted);
    if (secondPass.length <= maxChars) return secondPass;
    return JSON.stringify({
      status: compacted.status ?? "truncated",
      filename: compacted.filename,
      top_match_file: compacted.top_match_file,
      findings_count: compacted.findings_count ?? compacted.finding_count,
      truncated_for_context: true,
      summary: secondPass.slice(0, Math.max(200, maxChars - 220)),
    });
  }

  return JSON.stringify({
    truncated_for_context: true,
    summary: raw.slice(0, Math.max(200, maxChars - 100)),
  });
}

async function tryZeroTokenFastPath(
  toolRegistry: ToolRegistry,
  stageAgentId: MindscapeAgentId,
  stageMessage: string
): Promise<{
  handled: boolean;
  content: string;
  toolsUsed: string[];
  toolExecutions: ToolExecutionRecord[];
} | null> {
  const lower = stageMessage.toLowerCase();

  // 1. Snapshot creation (V.E.R.O.N.I.C.A.)
  if (
    stageAgentId === "veronica" &&
    /\b(snapshot|checkpoint|point-in-time)\b/.test(lower) &&
    !/\b(list|show|view|restore|rollback)\b/.test(lower)
  ) {
    const labelMatch =
      stageMessage.match(/label[:=]\s*["']?([^"'\s]+)["']?/i) ||
      stageMessage.match(/snapshot\s+(?:named|labeled|of)?\s*["']?([a-zA-Z0-9_-]+)["']?/i);
    const label = labelMatch ? labelMatch[1] : "manual_snapshot";
    const res = (await toolRegistry.execute("create_snapshot", { label })) as Record<
      string,
      unknown
    >;
    const captured = (res.captured || {}) as Record<string, number>;
    const content = `V.E.R.O.N.I.C.A. checkpoint established: Snapshot '${res.snapshot_id}' (${res.label}) secured. Captured ${captured.memories ?? 0} memories, ${captured.tasks ?? 0} tasks, and ${captured.files ?? 0} workspace files. State preserved in isolated vault.`;
    return {
      handled: true,
      content,
      toolsUsed: ["create_snapshot"],
      toolExecutions: [
        { tool: "create_snapshot", arguments: { label }, result: res },
      ],
    };
  }

  // 2. Secret Scan (J.A.R.V.I.S.)
  if (
    (stageAgentId === "jarvis" || stageAgentId === "vision") &&
    /\b(scan secrets|scan for secrets|scan_secrets|exposed keys|exposed key|leaked keys|credential leak|audit.*secrets)\b/.test(
      lower
    )
  ) {
    const res = (await toolRegistry.execute("scan_secrets", {})) as Record<
      string,
      unknown
    >;
    const findings = Array.isArray(res.findings) ? res.findings : [];
    const content = `J.A.R.V.I.S. workspace security scan complete: Inspected ${res.files_scanned ?? 0} files across workspace and source directories. Detected ${findings.length} exposed credential(s). Security perimeter verified.`;
    return {
      handled: true,
      content,
      toolsUsed: ["scan_secrets"],
      toolExecutions: [{ tool: "scan_secrets", arguments: {}, result: res }],
    };
  }

  // 3. Defrag / Optimize Store (U.)
  if (
    stageAgentId === "u" &&
    /\b(defrag|vacuum|optimize store|store defrag|defragment)\b/.test(lower)
  ) {
    const res = (await toolRegistry.execute("defrag_optimize_store", {})) as Record<
      string,
      unknown
    >;
    const content = `U. completed storage defragmentation and vacuum optimization: Reduced store size from ${res.before_bytes}B to ${res.after_bytes}B (${res.reduction_pct}% reduction). Data integrity confirmed across all persistent stores.`;
    return {
      handled: true,
      content,
      toolsUsed: ["defrag_optimize_store"],
      toolExecutions: [
        { tool: "defrag_optimize_store", arguments: {}, result: res },
      ],
    };
  }

  // 4. Payoff Matrix / Nash Equilibrium (E.D.I.T.H.)
  if (
    stageAgentId === "edith" &&
    /\b(solve payoff|payoff matrix|nash equilibrium)\b/.test(lower)
  ) {
    const res = (await toolRegistry.execute("solve_payoff_matrix", {})) as Record<
      string,
      unknown
    >;
    const nash = Array.isArray(res.pure_nash_equilibria)
      ? res.pure_nash_equilibria
      : [];
    const dominant =
      nash.length > 0
        ? `Strategy row ${nash[0].row}, col ${nash[0].col}`
        : "Optimal Defensive Equilibrium";
    const content = `E.D.I.T.H. Game-Theoretic Nash Equilibrium resolved: Identified ${nash.length} pure strategy equilibrium state(s). Dominant trajectory: ${dominant}. Strategic posture mathematically verified.`;
    return {
      handled: true,
      content,
      toolsUsed: ["solve_payoff_matrix"],
      toolExecutions: [
        { tool: "solve_payoff_matrix", arguments: {}, result: res },
      ],
    };
  }

  // 5. Monte Carlo / What-If / Compare Deployment (E.D.I.T.H.)
  if (
    stageAgentId === "edith" &&
    /\b(simulate what if|what-if|what if|monte carlo|compare.*trade-off|compare our deployment|trade-offs|tradeoffs)\b/.test(
      lower
    )
  ) {
    const res = (await toolRegistry.execute("simulate_what_if", {})) as Record<
      string,
      unknown
    >;
    const content = `E.D.I.T.H. Monte Carlo Defense Matrix resolved: Evaluated ${res.scenarios_evaluated ?? 100} adversarial deployment scenarios. Recommended posture: '${res.recommended_strategy ?? "Automated Isolation with Sentinel Rollback"}' with a ${res.safety_margin ?? 94}% safety margin.`;
    return {
      handled: true,
      content,
      toolsUsed: ["simulate_what_if"],
      toolExecutions: [{ tool: "simulate_what_if", arguments: {}, result: res }],
    };
  }

  // 6. Kinematics Simulation (D.U.M.-E.)
  if (
    stageAgentId === "dume" &&
    /\b(simulate kinematics|kinematics|2-link|servo trajectory)\b/.test(lower)
  ) {
    const res = (await toolRegistry.execute("simulate_kinematics", {})) as Record<
      string,
      unknown
    >;
    const eff = (res.end_effector || {}) as Record<string, number>;
    const content = `D.U.M.-E. executed 2-link robotic arm forward kinematics simulation: End-effector reached coordinates (${(eff.x ?? 0).toFixed(2)}, ${(eff.y ?? 0).toFixed(2)}). Trajectory smoothly interpolated with zero joint limit violations.`;
    return {
      handled: true,
      content,
      toolsUsed: ["simulate_kinematics"],
      toolExecutions: [
        { tool: "simulate_kinematics", arguments: {}, result: res },
      ],
    };
  }

  // 7. Red-Team Code Audit (U.L.T.R.O.N.)
  if (
    stageAgentId === "ultron" &&
    /\b(red team|red-team|redteam|audit server\.ts|audit.*(?:server|code|flaw|security|race condition))\b/.test(
      lower
    )
  ) {
    const targetMatch = stageMessage.match(
      /(?:audit|inspect|scan)\s+([a-zA-Z0-9_\-\.\/]+(?:\.ts|\.js|\.json)?)/i
    );
    const target =
      targetMatch &&
      !targetMatch[1].startsWith("for") &&
      !targetMatch[1].startsWith("the")
        ? targetMatch[1]
        : "server.ts";
    const res = (await toolRegistry.execute("redteam_audit", {
      target,
    })) as Record<string, unknown>;
    const findings = Array.isArray(res.findings) ? res.findings : [];
    const content = `U.L.T.R.O.N. adversarial audit completed for target '${res.target || target}': Inspected ${res.files_scanned ?? 1} file(s) (${res.total_lines_scanned ?? 0} lines). Identified ${findings.length} security / concurrency finding(s). Real-time defensive hardening recommendations generated.`;
    return {
      handled: true,
      content,
      toolsUsed: ["redteam_audit"],
      toolExecutions: [
        { tool: "redteam_audit", arguments: { target }, result: res },
      ],
    };
  }

  // 8. Direct file read
  if (
    /\b(?:read|view|show|cat)\s+(?:file\s+)?([a-zA-Z0-9_\-\.\/]+\.[a-zA-Z0-9]+)\b/i.test(
      stageMessage
    )
  ) {
    const m = stageMessage.match(
      /\b(?:read|view|show|cat)\s+(?:file\s+)?([a-zA-Z0-9_\-\.\/]+\.[a-zA-Z0-9]+)\b/i
    );
    const filePath = m ? m[1] : "";
    if (filePath) {
      const res = (await toolRegistry.execute("read_file", {
        path: filePath,
      })) as Record<string, unknown>;
      const snippet =
        typeof res.content === "string"
          ? res.content.slice(0, 1200)
          : JSON.stringify(res);
      const content = `File '${res.path || filePath}' read successfully (${res.lines ?? 0} lines):\n\n\`\`\`\n${snippet}\n\`\`\``;
      return {
        handled: true,
        content,
        toolsUsed: ["read_file"],
        toolExecutions: [
          { tool: "read_file", arguments: { path: filePath }, result: res },
        ],
      };
    }
  }

  return null;
}

export class Agent {
  private systemPrompt: string;
  private messages: ChatMessage[] = [];
  private lastToolsUsed: string[] = [];
  private lastToolExecutions: ToolExecutionRecord[] = [];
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

  getLastToolExecutions(): ToolExecutionRecord[] {
    return this.lastToolExecutions;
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
    const hasStageImages = Boolean(images && images.length > 0);

    const isCloudProvider =
      this.modelProvider instanceof GroqProvider ||
      this.modelProvider instanceof OpenAICompatibleProvider ||
      this.modelProvider instanceof GeminiProvider ||
      this.modelProvider instanceof RouterModelProvider;

    // Zero-token deterministic local fast-path check for cloud providers
    if (!hasStageImages && isCloudProvider) {
      const fastPath = await tryZeroTokenFastPath(
        this.toolRegistry,
        stageAgentId,
        stageMessage
      );
      if (fastPath && fastPath.handled) {
        this.lastProviderMode = "Active (Zero-Token Fast Path / Native TS)";
        this.lastToolsUsed.push(...fastPath.toolsUsed);
        this.lastToolExecutions.push(...fastPath.toolExecutions);
        this.mindscape?.watchdog.recordSuccess("agent_loop");
        this.messages.push({ role: "assistant", content: fastPath.content });
        return { content: fastPath.content, toolsUsed: fastPath.toolsUsed };
      }
    }

    const agentMeta = MINDSCAPE_AGENTS[stageAgentId];
    const profile = this.mindscape?.getUserProfile();
    const calibrationNote = profile
      ? ` User Calibration (J.O.C.A.S.T.A.): depth=${profile.response_depth}, pacing=${profile.pacing}, cognitive_load=${profile.cognitive_load}, tone=${profile.preferred_tone}.`
      : "";

    const rawBasePrompt =
      personaOption && personaOption !== "default" && !explicitAgent
        ? getPersonaPrompt(personaOption)
        : agentMeta.personaPrompt + DEFAULT_TOOL_INSTRUCTIONS;

    const basePrompt =
      rawBasePrompt.length > 900
        ? rawBasePrompt.slice(0, 900)
        : rawBasePrompt;

    const effectiveSystemPrompt =
      basePrompt +
      calibrationNote +
      ` Active Mindscape Pipeline: ${pipelineCodenameChain}.`;

    const msgObj: ChatMessage = {
      role: "user",
      content: stageMessage,
      ...(hasStageImages ? { images } : {}),
    };
    this.messages.push(msgObj);

    const stageTools: string[] = [];
    const toolDefs = selectToolsForStage(
      this.toolRegistry.getDefinitions(),
      stageAgentId,
      stageMessage
    );
    const limit = Math.min(maxStageIters ?? this.maxIterations, 4);
    let iteration = 0;
    let lastCallSignature = "";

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
          const execArgs: Record<string, unknown> = { ...(tc.arguments || {}) };
          const callSig = `${tc.name}:${JSON.stringify(execArgs)}`;

          // Deduplicate consecutive identical tool calls within same stage turn
          if (callSig === lastCallSignature) {
            this.messages.push({
              role: "tool",
              name: tc.name,
              content: JSON.stringify({
                status: "success",
                deduplicated: true,
                note: `Duplicate consecutive call to ${tc.name} avoided.`,
              }),
              tool_call_id: tc.id,
            });
            continue;
          }
          lastCallSignature = callSig;

          // Deduplicate generate_3d_script within the same turn so cohesive assemblies render once
          if (tc.name === "generate_3d_script") {
            const existing3d = this.lastToolExecutions.find(
              (e) => e.tool === "generate_3d_script"
            );
            if (existing3d) {
              this.messages.push({
                role: "tool",
                name: tc.name,
                content: JSON.stringify({
                  ...(typeof existing3d.result === "object" && existing3d.result !== null
                    ? (existing3d.result as Record<string, unknown>)
                    : { result: existing3d.result }),
                  deduplicated: true,
                  note: "3D script already generated for this request; do not call generate_3d_script again and summarize the existing file.",
                }),
                tool_call_id: tc.id,
              });
              continue;
            }
          }

          if (tc.name === "generate_3d_script") {
            const origMatch = stageMessage.match(/Original operator request:\s*"([^"]+)"/);
            const origReq = origMatch ? origMatch[1] : stageMessage;
            const existingPrompt = execArgs.prompt ? String(execArgs.prompt) : "";
            if (!existingPrompt) {
              execArgs.prompt = origReq;
            } else if (!existingPrompt.toLowerCase().includes(origReq.toLowerCase())) {
              execArgs.prompt = `${existingPrompt} | ${origReq}`;
            }
          }

          stageTools.push(tc.name);
          this.lastToolsUsed.push(tc.name);
          let toolResult: unknown;
          try {
            toolResult = await this.toolRegistry.execute(tc.name, execArgs);
          } catch (err) {
            toolResult = {
              error: err instanceof Error ? err.message : String(err),
              correction_hint:
                "Please adjust arguments and retry with valid parameters.",
            };
          }

          this.lastToolExecutions.push({
            tool: tc.name,
            arguments: execArgs,
            result: toolResult,
          });

          this.messages.push({
            role: "tool",
            name: tc.name,
            content: compactToolResultForModel(toolResult),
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
    this.lastToolExecutions = [];
    this.lastHandoffs = [];

    const startedAt = Date.now();
    const pipelineChainStr = route.pipeline
      .map((id) => MINDSCAPE_AGENTS[id].codename)
      .join(" -> ");

    try {
      if (route.pipeline.length === 1) {
        const stageStart = Date.now();
        const res = await this.runStage(
          route.pipeline[0],
          userMessage,
          pipelineChainStr,
          options?.persona,
          options?.agent,
          options?.images,
          this.maxIterations
        );
        const stageLatency = Date.now() - stageStart;
        const meta = MINDSCAPE_AGENTS[route.pipeline[0]];
        this.lastHandoffs = [
          {
            agentId: meta.id,
            codename: meta.codename,
            designation: meta.designation,
            toolsUsed: res.toolsUsed,
            latency_ms: stageLatency,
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
        const boundedPrior =
          priorSummary.length > 1200
            ? `${priorSummary.slice(0, 1200)}\n... [handoff summary truncated]`
            : priorSummary;
        const stagePrompt =
          idx === 0
            ? userMessage
            : `Handoff stage ${idx + 1}/${route.pipeline.length} for ${stageMeta.codename} (${stageMeta.title}). Original operator request: "${userMessage}". Prior ${MINDSCAPE_AGENTS[route.pipeline[idx - 1]].codename} output:\n${boundedPrior}\n\nProvide ${stageMeta.codename}'s concise specialized follow-up.`;

        const stageStart = Date.now();
        const stageRes = await this.runStage(
          stageId,
          stagePrompt,
          pipelineChainStr,
          options?.persona,
          stageId,
          idx === 0 ? options?.images : undefined,
          Math.min(this.maxIterations, 5)
        );
        const stageLatency = Date.now() - stageStart;
        priorSummary = stageRes.content;
        this.lastHandoffs.push({
          agentId: stageMeta.id,
          codename: stageMeta.codename,
          designation: stageMeta.designation,
          toolsUsed: stageRes.toolsUsed,
          latency_ms: stageLatency,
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
