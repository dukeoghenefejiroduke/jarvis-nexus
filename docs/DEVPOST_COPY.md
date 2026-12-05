# V.I.S.I.O.N. Mindscape — Devpost Submission Copy

## Project Title
**V.I.S.I.O.N. Mindscape: 10-AI Autonomous Multi-Agent & Multimodal Assistant Platform**

## Inspiration
Modern AI interfaces remain mostly single-persona chat boxes with no rollback safety, no adversarial self-review, no visual screen/camera grounding, and brittle voice turns that cannot be interrupted. We evolved JARVIS Nexus into **V.I.S.I.O.N. Mindscape**—a pure-software 10-entity autonomous mesh combining ultra-fast cloud routing with local cryptographic security, game-theoretic simulation, isolated sandbox self-healing, and full-duplex voice barge-in.

## What It Does
- **Multi-Provider Routing**: Dispatches low-latency text and tool calls to **Groq** (`openai/gpt-oss-20b`), routes webcam/screen/image vision turns to **Google Gemini** (`@google/genai`), supports optional **Nebius** fallback, and runs 100% offline via `MockModelProvider`.
- **10-AI Mindscape Entities**:
  - **V.I.S.I.O.N.** (Orchestrator), **J.A.R.V.I.S.** (AES-256-GCM Vault & Leak Scanner), **F.R.I.D.A.Y.** (Tactical Ops), **E.D.I.T.H.** (Payoff Matrix Nash Solver & Monte Carlo Simulator), **U.** (Defrag, Trace & Media Inspector), **D.U.M.-E.** (Circuit-Breaker Watchdog & Pure-Software 2-Link Kinematics), **U.L.T.R.O.N.** (Adversarial Red-Team Auditor), **J.O.C.A.S.T.A.** (Cognitive-Load & Pacing Profiler), **K.A.R.E.N.** (HUD Copilot), and **V.E.R.O.N.I.C.A.** (Snapshots, Rollback, `node:vm` Sandbox & Quarantine).
- **Multimodal & Self-Healing Skills**: Browser camera/screen capture analysis, SSRF-safe web extraction, procedural `build123d` / Three.js 3D code generation, and an automated V.E.R.O.N.I.C.A. + U. + U.L.T.R.O.N. self-healing loop.
- **Full-Duplex Barge-In Voice HUD**: Web Audio API Acoustic Echo Cancellation + Voice Activity Detection interrupting `speechSynthesis` and aborting in-flight requests via `AbortController`.

## How We Built It
- **Runtime & Language**: Node.js 22, TypeScript (`NodeNext`), and Express 5 (`server.ts`).
- **Cloud AI Adapters**: OpenAI-compatible `GroqProvider` (`openai/gpt-oss-20b`), official `@google/genai` SDK `GeminiProvider`, `NebiusProvider`, and offline `MockModelProvider`.
- **Security & Containment**: `node:crypto` AES-256-GCM encryption, `node:vm` timeout-bounded sandbox, workspace path/symlink sanitization, SSRF IP/protocol filtering, and secret redaction.
- **Frontend HUD**: Zero-build responsive dashboard (`public/index.html`) featuring agent switching, pipeline badges, Web Audio VAD meter, canvas frame capture, and Qloo Cultural Discovery.

## Challenges We Overcame
- Orchestrating 10 distinct agent personas and multi-agent pipelines without losing deterministic tool behavior offline.
- Implementing safe VM sandboxing, snapshot rollback across memories/tasks/files, and SSRF URL guards cleanly in pure Node.js standard modules.
- Building full-duplex browser voice barge-in with `echoCancellation` and `AbortController` cancellation.

## Accomplishments We're Proud Of
- Complete 10-AI Mindscape implementation passing unit and live HTTP integration tests (`npm test`, `tsc --noEmit`, `npm run build`).
- Zero API key requirement out of the box alongside live Groq + Gemini multimodal routing.
- Real AES-256-GCM encryption, Nash equilibrium solver, Monte Carlo risk simulator, 2-link inverse kinematics, and self-healing code loop accessible via both chat tools and the Mindscape Ops Lab.

## Built With
- TypeScript / Node.js 22 / Express
- Groq (`openai/gpt-oss-20b`) & Google Gemini (`@google/genai`)
- Qloo Cultural Intelligence API v2
- Web Audio API / Web Speech API / HTML5 Canvas
