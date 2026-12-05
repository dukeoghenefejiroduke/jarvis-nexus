# V.I.S.I.O.N. Mindscape — Product Overview & Description

## Project Title
**V.I.S.I.O.N. Mindscape: 10-AI Autonomous Multi-Agent & Multimodal Assistant Platform**

## Inspiration
Traditional AI assistants are single-threaded chat boxes disconnected from local workspace security, quantitative simulation, visual screen awareness, and interruptible voice workflows. We upgraded JARVIS Nexus into **V.I.S.I.O.N. Mindscape**—an autonomous, pure-software 10-entity platform that runs everywhere from local developer workstations to cloud deployments.

## What It Does
- **Multi-Provider LLM Router (`src/models.ts`)**: Sends text & JSON tool-calling turns to **Groq** (`openai/gpt-oss-20b`), sends camera/screen/uploaded image turns to **Google Gemini** (`@google/genai`), supports optional **Nebius** fallback, and runs 100% offline via `MockModelProvider`.
- **10-AI Mindscape Orchestration (`src/agent.ts`, `src/mindscape.ts`)**: Unites `V.I.S.I.O.N.`, `J.A.R.V.I.S.`, `F.R.I.D.A.Y.`, `E.D.I.T.H.`, `U.`, `D.U.M.-E.`, `U.L.T.R.O.N.`, `J.O.C.A.S.T.A.`, `K.A.R.E.N.`, and `V.E.R.O.N.I.C.A.` with `@agent` summoning and multi-agent pipelines.
- **Cryptographic Vault & Security Auditing**: Real `AES-256-GCM` encryption/decryption, leaked key detection, and U.L.T.R.O.N. red-team audits.
- **Quantitative & Engineering Solvers**: Game-theory Nash/dominant/mixed equilibrium solver, Monte Carlo risk simulator, store defragmentation, crash watchdog circuit breakers, and pure-software 2-link kinematics trajectories.
- **Vision, Web Automation & Self-Healing**: Webcam/screen capture inspection, SSRF-safe web research extraction, `build123d` / Three.js 3D script generation, and V.E.R.O.N.I.C.A. snapshot + `node:vm` self-healing execution.
- **Full-Duplex Barge-In HUD (`public/index.html`)**: Web Audio AEC + VAD energy interruption (`speechSynthesis.cancel()` + `AbortController`), live telemetry, Mindscape Ops Lab, and Qloo Cultural Discovery.

## How We Built It
- **Runtime**: Node.js 22, TypeScript (`NodeNext`), and Express 5 (`server.ts`).
- **Cloud Providers**: `GroqProvider` (`https://api.groq.com/openai/v1`), `GeminiProvider` (`@google/genai`), `NebiusProvider`, and deterministic `MockModelProvider`.
- **Security**: `node:crypto` AES-256-GCM, `node:vm` sandbox timeouts, workspace path containment, SSRF host/IP filtering, and secret redaction.

## Accomplishments We're Proud Of
- Complete 10-AI orchestration running seamlessly both offline (`npm test` passing 8/8 suites) and with live Groq + Gemini routing.
- Real cryptographic, game-theory, kinematics, and VM self-healing tools wired into both natural-language chat and interactive Mindscape Ops cards.
- True browser-native voice barge-in and live camera/screen capture without heavyweight client bundlers.

## Built With
- Node.js 22 & TypeScript
- Express 5
- Groq (`openai/gpt-oss-20b`) & Google Gemini (`@google/genai`)
- Qloo Cultural Intelligence API v2
- HTML5 / CSS3 / Web Audio API / Web Speech API
