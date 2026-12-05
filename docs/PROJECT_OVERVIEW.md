# V.I.S.I.O.N. Mindscape — Project Overview & Architecture Guide

## 1. Project Title
**V.I.S.I.O.N. Mindscape: 10-AI Autonomous Multi-Agent & Multimodal Platform**

## 2. One-Line Tagline
A pure-software 10-entity autonomous assistant framework combining Groq + Gemini multimodal routing, AES-256-GCM security, game-theory simulation, V.E.R.O.N.I.C.A. snapshot rollback, self-healing code loops, and a full-duplex barge-in HUD.

## 3. Short Description
V.I.S.I.O.N. Mindscape evolves JARVIS Nexus into a TypeScript + Express multi-agent platform running on Node.js 22. It pairs an intelligent `RouterModelProvider` with persistent memory/task stores, sandboxed file intelligence, cryptographic and red-team security tools, strategic decision solvers, and a multimodal browser HUD (`public/index.html`).

## 4. Problem
Single-agent chat tools lose session continuity, lack isolated dry-run/rollback safety for generated scripts, cannot inspect live camera/screen frames or critique their own security flaws, and force rigid uninterruptible speech turns.

## 5. Solution
V.I.S.I.O.N. Mindscape delegates work across 10 specialized AI entities sharing unified context, backed by `V.E.R.O.N.I.C.A.` snapshots/rollback, `D.U.M.-E.` circuit-breaker watchdogs, `J.O.C.A.S.T.A.` cognitive calibration, and zero-key offline fallback.

## 6. Key Features
- **Multi-Provider Routing (`src/models.ts`)**: Automatic dispatch to Groq (`openai/gpt-oss-20b`) for text/tools, Google Gemini (`@google/genai`) for visual frames, optional Nebius backup, and offline `MockModelProvider`.
- **10-AI Entity Mesh (`src/agent.ts`, `src/mindscape.ts`)**: Supports `@agent` summoning and automated multi-agent pipelines across `V.I.S.I.O.N.`, `J.A.R.V.I.S.`, `F.R.I.D.A.Y.`, `E.D.I.T.H.`, `U.`, `D.U.M.-E.`, `U.L.T.R.O.N.`, `J.O.C.A.S.T.A.`, `K.A.R.E.N.`, and `V.E.R.O.N.I.C.A.`.
- **Vision, Web & Self-Coding (`src/webAndSelfHeal.ts`)**: Live webcam/screen frame inspection, SSRF-guarded URL extraction, procedural `build123d` / Three.js 3D codegen, and self-healing VM execution loops.
- **Full-Duplex Barge-In HUD (`public/index.html`)**: Web Audio AEC + VAD energy interruption canceling speech output and aborting active HTTP requests on speech onset, plus the interactive Mindscape Ops Lab and Qloo Cultural Studio.
- **Production Security (`src/security.ts`, `src/fileManager.ts`)**: Path/symlink sanitization, SSRF IP/protocol blocks, secret redaction (`[REDACTED]`), bounded `node:vm` execution, and `PUBLIC_DEMO_MODE` restrictions.

## 7. Technical Architecture
Modular TypeScript (`NodeNext`) backend (`server.ts` + `src/*.ts`) compiled via `tsc`, tested via `tsx --test tests/*.test.ts` (`npm test`), and served on port `3000`.

## 8. Cloud Provider Integration
- **`GroqProvider` (`src/groqProvider.ts`)**: OpenAI-compatible client pointing to `https://api.groq.com/openai/v1` with `GROQ_MODEL=openai/gpt-oss-20b`.
- **`GeminiProvider` (`src/geminiProvider.ts`)**: Native `@google/genai` client supporting multimodal `inlineData` images and `functionDeclarations`.
- **`NebiusProvider` (`src/models.ts`)**: OpenAI-compatible backup adapter for Nebius Token Factory.

## 9. Security & Offline Capabilities
- Works 100% offline with zero API keys via `MockModelProvider`.
- Verified end-to-end with unit and live HTTP integration tests (`npm test`), TypeScript type checking (`npm run lint`), and production compilation (`npm run build`).
