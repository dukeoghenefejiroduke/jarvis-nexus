# V.I.S.I.O.N. Mindscape — System Architecture & Design

## 1. System Overview

V.I.S.I.O.N. Mindscape (built on JARVIS Nexus) is a pure-software, 10-AI autonomous multi-agent and multimodal assistant platform engineered on **Node.js 22**, **TypeScript**, and **Express**. It pairs a multi-provider model router (Groq for ultra-low-latency text/tool reasoning, Google Gemini for multimodal vision, and an offline `MockModelProvider` fallback) with persistent memory/task stores, sandboxed workspace intelligence, cryptographic vault utilities, game-theory/Monte Carlo solvers, virtual kinematics, isolated VM sandboxing with snapshot rollback, and a browser HUD featuring full-duplex AEC/VAD voice barge-in.

---

## 2. High-Level Data Flow

```
[Web HUD: public/index.html]
   ├── Full-Duplex Barge-In Voice (Web Audio AEC + VAD + AbortController)
   ├── Camera / Screen Share Frame Capture (getUserMedia / getDisplayMedia)
   └── 10-AI Entity Switcher & Mindscape Ops Lab
                 │
                 ▼  (REST /api/* on :3000)
          [Express Server (server.ts)]
                 │
                 ▼
     [V.I.S.I.O.N. Orchestrator (src/agent.ts)] ◄──► [ContextManager + J.O.C.A.S.T.A.]
        │                  │                  │
        ▼                  ▼                  ▼
 [MindscapeService]  [ToolRegistry]   [Stores & FileManager]
  (src/mindscape.ts)  (src/tools.ts)   (src/stores.ts, fileManager.ts)
                           │
                           ▼
             [RouterModelProvider (src/models.ts)]
              ├── Text / Tools ──► GroqProvider (src/groqProvider.ts)
              ├── Vision Turns ──► GeminiProvider (src/geminiProvider.ts)
              ├── Cloud Backup ──► NebiusProvider (src/models.ts)
              └── Offline / CI ──► MockModelProvider (src/models.ts)
```

---

## 3. Core Architectural Modules

### 3.1 Multi-Provider Model Routing (`src/models.ts`, `src/groqProvider.ts`, `src/geminiProvider.ts`, `src/config.ts`)
- **`GroqProvider`**: OpenAI-compatible client pointing to `https://api.groq.com/openai/v1` using `GROQ_API_KEY` (default `openai/gpt-oss-20b`) for fast text reasoning and JSON tool calling.
- **`GeminiProvider`**: Native `@google/genai` SDK client using `GEMINI_API_KEY` (default `gemini-4-hydrogen`, blocks deprecated `gemini-1.5-*` and `gemini-2.0-*` models) for multimodal `inlineData` image/frame vision and function calling.
- **`NebiusProvider`**: Optional OpenAI-compatible backup pointing to Nebius Token Factory.
- **`MockModelProvider`**: Deterministic offline provider supporting standard assistant tools and all Mindscape tools with zero API keys or network calls.
- **`RouterModelProvider`**: Automatically inspects turn payloads—routing visual turns with image attachments to Gemini and text/tool turns to Groq—with transparent fallback on missing credentials or errors.

### 3.2 V.I.S.I.O.N. Core Orchestrator & 10-AI Mesh (`src/agent.ts`, `src/mindscape.ts`)
- **`resolveMindscapeRoute`**: Supports explicit UI selection, direct `@agent` mentions (`@jarvis`, `@friday`, `@edith`, `@u`, `@dume`, `@ultron`, `@jocasta`, `@karen`, `@veronica`), and intent-based multi-agent pipelines (e.g., visual captures -> `["u", "karen"]`, self-healing -> `["veronica", "u", "ultron"]`, full audit -> `["veronica", "ultron", "jarvis"]`).
- **Dynamic Calibration**: Injects **J.O.C.A.S.T.A.**'s persistent user profile (`response_depth`, `pacing`, `cognitive_load`, `preferred_tone`) and active pipeline metadata into every reasoning iteration.
- **Resilience Instrumentation**: Reports `agent_loop`, `tool_executor`, `vision_router`, and `sandbox_runner` heartbeats and failures to **D.U.M.-E.**'s `WatchdogSupervisor`.

### 3.3 Mindscape Engines (`src/mindscape.ts`)
- **J.A.R.V.I.S. Security Vault & Housekeeping**: Authenticated `AES-256-GCM` encryption/decryption using `crypto.scryptSync` key derivation + 12-byte random IVs + auth tags, workspace secret-leak regex auditing, and temp-file housekeeping.
- **E.D.I.T.H. Game Theory & Risk Simulation**: Computes dominant strategies, pure Nash equilibria, row maximin strategies, and 2x2 mixed-strategy equilibria; runs Box-Muller Geometric Brownian Motion Monte Carlo risk simulations (`p10`, `p50`, `p90`, loss probability).
- **U. Maintenance & Media**: Compacts `MemoryStore` and `TaskStore`, inspects recent error audit traces, validates JSON files across the workspace, and summarizes visual frames offline.
- **D.U.M.-E. Watchdog & Virtual Kinematics**: Software-only `WatchdogSupervisor` tripping circuit breakers (`OPEN`) after 3 worker failures and supporting `suppressFireAndRecover` (`HALF_OPEN` restarts); plus a 2-link planar inverse/forward kinematics solver with cubic Hermite easing (`simulateKinematics`).
- **U.L.T.R.O.N. Adversarial Red-Team**: Audits workspace files for exposed keys, `eval`/`new Function`, unsafe DOM HTML sinks (`innerHTML`), and missing rollback checkpoints.
- **J.O.C.A.S.T.A. & K.A.R.E.N.**: Persistent preference calibration and high-signal HUD TL;DRs / one-step commands / alerts.
- **V.E.R.O.N.I.C.A. Containment**: Captures full point-in-time snapshots of memories, tasks, and workspace files with one-click rollback, quarantines failing modules, and executes untrusted JavaScript inside a bounded `node:vm` sandbox (`timeoutMs` capped at 3000 ms).

### 3.4 Web Automation, 3D Codegen & Self-Healing (`src/webAndSelfHeal.ts`)
- **SSRF-Guarded Web Extraction (`validateSafePublicUrl`, `webFetchExtract`, `webWorkflow`)**: Enforces HTTP/HTTPS schemes, blocks embedded credentials, loopback/RFC 1918/metadata IPs, and extracts titles, headings, links, and sanitized text.
- **Procedural 3D Script Generator (`generate3dScript`)**: Outputs runnable Python (`build123d`) or JavaScript (`Three.js`) parametric geometry scripts inside `data/workspace`.
- **Self-Healing Loop (`selfHealScript`)**: Takes a **V.E.R.O.N.I.C.A.** snapshot, runs the candidate script in the VM sandbox, routes errors through **U.** trace classification and **U.L.T.R.O.N.** critique, synthesizes deterministic fixes, and re-verifies or rolls back cleanly.

### 3.5 Stores, Workspace Containment & Protocols (`src/stores.ts`, `src/fileManager.ts`, `src/protocols.ts`, `src/qloo.ts`)
- **`MemoryStore` & `TaskStore`**: Category-indexed memory records (`exportState`, `restoreState`, `defrag`) and prioritized task queues (`pending`, `in_progress`, `completed`, `cancelled`).
- **`FileManager`**: Path-sanitized sandbox inside `data/workspace` supporting `.txt`, `.md`, `.csv`, `.json`, `.js`, `.py`, `.ts` with CSV statistics, JSON summaries, symlink-escape rejection, and snapshot deletion.
- **`ProtocolEngine`**: Orchestrates `morning_briefing`, `analyze_project`, `workspace_audit`, `system_diagnostics`, `reset_session`, `full_mindscape_audit`, `veronica_quarantine_drill`, `edith_wargame`, and `u_defrag_maintenance`.
- **`Qloo` Studio**: Cross-category cultural discovery endpoints and tool handlers (`/api/cultural/*`).

### 3.6 Express Server & Mindscape HUD (`server.ts`, `public/index.html`)
- Serves the responsive dashboard and `/api/*` endpoints on port `3000` with an `8mb` JSON limit (supporting base64 camera/screen frames), CORS/no-cache headers, audit export, live telemetry (`/api/telemetry`), and `PUBLIC_DEMO_MODE` protection.
