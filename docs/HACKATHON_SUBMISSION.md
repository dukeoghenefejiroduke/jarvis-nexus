# V.I.S.I.O.N. Mindscape — Hackathon Submission

## 1. Project Title
**V.I.S.I.O.N. Mindscape: 10-AI Autonomous Multi-Agent & Multimodal Assistant Platform**

## 2. One-Line Tagline
A pure-software 10-entity autonomous AI mesh with Groq + Gemini multimodal routing, AES-256-GCM vault security, game-theory & Monte Carlo solvers, V.E.R.O.N.I.C.A. snapshot rollback, self-healing sandboxing, and a full-duplex barge-in voice HUD.

## 3. Short Description
V.I.S.I.O.N. Mindscape upgrades JARVIS Nexus into a Node.js 22 + TypeScript + Express multi-agent ecosystem. Built for zero-key offline reliability and high-speed cloud intelligence, it routes text/tool reasoning to **Groq** (`openai/gpt-oss-20b`), vision/frame analysis to **Google Gemini** (`@google/genai`), and falls back seamlessly to `MockModelProvider` offline. All 10 Mindscape entities (`V.I.S.I.O.N.`, `J.A.R.V.I.S.`, `F.R.I.D.A.Y.`, `E.D.I.T.H.`, `U.`, `D.U.M.-E.`, `U.L.T.R.O.N.`, `J.O.C.A.S.T.A.`, `K.A.R.E.N.`, `V.E.R.O.N.I.C.A.`) collaborate through `@agent` summoning, automated pipelines, and the Mindscape Ops Lab.

## 4. Problem
Single-model chat interfaces lack domain separation, cannot safely test and roll back code modifications, provide no adversarial red-team review, ignore visual workspace/screen context, and lock users into rigid turn-by-turn audio without natural voice interruption.

## 5. Solution
V.I.S.I.O.N. Mindscape unifies:
- **10 Specialized AI Roles** sharing memory, tasks, and workspace state.
- **Intelligent Multi-Provider Routing** (`RouterModelProvider` across Groq, Gemini, Nebius, and Mock).
- **Containment & Self-Healing** (V.E.R.O.N.I.C.A. snapshots + `node:vm` sandbox + U./U.L.T.R.O.N. patch & verify).
- **Full-Duplex Multimodal HUD** (AEC + VAD barge-in voice + camera/screen capture).

## 6. Key Features
- **Groq & Gemini Routing**: Low-latency text/tool calling (`openai/gpt-oss-20b`) + multimodal `inlineData` image analysis (`gemini-4-hydrogen`).
- **J.A.R.V.I.S. Vault & Leak Scanner**: Real `AES-256-GCM` encryption/decryption and workspace secret scanning.
- **E.D.I.T.H. Simulation Engine**: 2-player payoff matrix Nash/dominant-strategy solver + Monte Carlo what-if simulation.
- **D.U.M.-E. Software Watchdog & Kinematics**: Circuit-breaker worker supervisor ("fire suppression") and pure-software 2-link planar IK/FK kinematics.
- **U.L.T.R.O.N. & K.A.R.E.N.**: Unfiltered red-team audits and instant HUD TL;DRs/alerts.
- **SSRF-Safe Web Research & 3D Codegen**: Public-URL extractor + `build123d` / Three.js script generation + Qloo Cultural Discovery.

## 7. Technical Architecture
Built cleanly in TypeScript (`NodeNext` ESM) and Express (`server.ts`) with modular providers (`src/groqProvider.ts`, `src/geminiProvider.ts`, `src/models.ts`), agent router (`src/agent.ts`), 10-AI engines (`src/mindscape.ts`), web/self-healing skills (`src/webAndSelfHeal.ts`), stores (`src/stores.ts`), and `public/index.html`.

## 8. Security
- Strict `FileManager` workspace containment and symlink validation.
- SSRF guard (`validateSafePublicUrl`) blocking private IPs, loopback, and metadata addresses.
- Secret redaction (`[REDACTED]`), bounded tool execution, `node:vm` timeout isolation, and `PUBLIC_DEMO_MODE` guards.

## 9. Offline Capabilities & Verification
Fully operational offline via `MockModelProvider` (`MODEL_PROVIDER=mock` or automatic fallback). Verified via `npm test` (`tsx --test tests/*.test.ts` — 8 test suites passing), `npm run lint` (`tsc --noEmit`), and `npm run build`.

## 10. Demo Flow
1. Start the server with `npm run dev`.
2. Open `http://127.0.0.1:3000`.
3. Summon `@edith`, `@ultron`, `@veronica`, capture a camera/screen frame, or explore the **🛰️ Mindscape Ops** and **⚡ Protocols** tabs.
4. Click **🚀 Demo Flow** for the automated multi-agent walkthrough.
