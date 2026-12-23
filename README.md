This project controls ONLY devices and accounts the user owns and has connected with permission. No hacking, no spying, no impersonation, no weapons.
Own devices only. MCU-inspired, not Marvel. MIT License (`LICENSE`). Zero keys in code.

# V.I.S.I.O.N. Mindscape (v7 — 1 Brain, 8 Engines, 24 Faces)

> Pure-software, local-first multi-device & wearable platform powered by Node.js, TypeScript, Express, Groq, Google Gemini, MongoDB, WebSocket/SSE sync, IndexedDB mirror, and offline `MockModelProvider`.

---

## Architecture (V7 Locked Spec)
- **1 Brain, 8 Engines, 24 Faces:** Switching faces changes **voice and style only** while sharing one unified Core Brain and memory.
  - **8 Engines:** `Memory`, `Search`, `Home`, `Safety`, `Voice/UI`, `Builder/3D`, `Wearable`, `Core`.
  - **24 Faces:** `VISION`, `JARVIS`, `FRIDAY`, `EDITH`, `TONY STARK AI`, `JOCASTA`, `HEIMDALL`, `VERONICA`, `ZOLA`, `U`, `DUM-E`, `ULTRON` (sim only, JOCASTA-locked), `KAREN`, `WIZEY` (hardware bridge), `BARF`, `GRIOT`, `NATALIE`, `EVIE`, `MISS MINUTES`, `AIDA`, `HERBIE`, `MAINFRAME`, `SUPREME INTELLIGENCE`, and `#24 Reserved` (`T.A.D.A.S.H.I.` fallback slot).
- **Platform & Signal Flow:** `Earbuds → App/Wearable → Core → Hub → Device → Ear`
  - **Web:** Dashboard only (no direct physical hardware bridge).
  - **App:** iOS / Android / Windows / Mac (mic/speaker, wake `"Vision"`).
  - **Hub:** Pi / Mini-PC (WiFi / Zigbee / Matter).
  - **Wearable:** Earbuds + Watch (Bluetooth or LTE/WiFi standalone, no phone needed).
  - **MyApps:** User adds own apps only (no Siri / Gemini / Alexa delegation; removing an app revokes access immediately).

## What It Does
V.I.S.I.O.N. Mindscape combines:
- **Intelligent Multi-Provider LLM Routing (`src/models.ts`, `src/groqProvider.ts`, `src/geminiProvider.ts`)**: Routes low-latency text and tool-calling turns to **Groq** (`openai/gpt-oss-20b`), routes webcam/screen/image vision turns to **Google Gemini** (`@google/genai`), supports optional Nebius fallback, and runs 100% offline via `MockModelProvider` when API keys are omitted or rate-limited.
- **Multimodal Vision, Web Automation & Self-Coding (`src/webAndSelfHeal.ts`, `src/tools.ts`)**: Live camera/screen/image frame analysis, SSRF-guarded URL fetching and multi-step extraction, procedural `build123d` / Three.js 3D script generation with printer bed splits + BOM, and a V.E.R.O.N.I.C.A.-backed self-healing sandbox loop.
- **True Full-Duplex Barge-In Voice & Mindscape HUD (`public/index.html`)**: Browser Web Audio API Acoustic Echo Cancellation (`echoCancellation: true`, `noiseSuppression: true`), Voice Activity Detection (VAD), low-confidence STT verification & accent learning, and instant `"Calm / listen / stop"` voice pause.
- **Persistent State, Workspace Security & Cultural Intelligence (`src/stores.ts`, `src/fileManager.ts`, `src/qloo.ts`)**: Instant DB memory capture, overdue-aware tasks/reminders, sandboxed workspace operations (`.txt`, `.md`, `.csv`, `.json`, `.js`, `.py`, `.ts`), automated secret redaction (`[REDACTED]`), and J.O.C.A.S.T.A. Asimov-Law guardrails.

---

## The 10 Mindscape Entities

| Codename | Role | Core Capabilities |
| :--- | :--- | :--- |
| **V.I.S.I.O.N.** | Core Orchestrator | Master intent classification, multi-agent pipelines, unified context, tool permission gatekeeper |
| **J.A.R.V.I.S.** | Security, Housekeeping & Encryption | Authenticated AES-256-GCM encryption/decryption (`encrypt_secret`/`decrypt_secret`), workspace secret leak audits, temp/cache cleanup, briefings |
| **F.R.I.D.A.Y.** | Socialization, Humor & Tactical Ops | Witty conversational interface, tactical execution planning, live task/project awareness |
| **E.D.I.T.H.** | Game Theory, Defense & Simulation | Payoff matrix solver (dominant strategies, pure Nash & 2x2 mixed equilibria, maximin) & Monte Carlo what-if risk modeling |
| **U.** | Maintenance, Defragger & Media Analyzer | Memory/task store compaction (`defragOptimizeStore`), audit trace inspection, JSON integrity verification, multimodal frame inspection |
| **D.U.M.-E.** | Crash Watchdog & Virtual Kinematics | Circuit-breaker worker supervisor ("fire suppression") & pure-software 2-link planar IK/FK kinematics with cubic Hermite trajectories |
| **U.L.T.R.O.N.** | Adversarial Red-Team & Critic | Unfiltered security/architecture auditor hunting exposed secrets, dynamic `eval`/`Function` usage, DOM sinks, and missing rollback baselines |
| **J.O.C.A.S.T.A.** | Human Context & Preference Synthesis | Persistent user-preference & cognitive-load profiler (`response_depth`, `pacing`, `cognitive_load`, `preferred_tone`) calibrating prompts dynamically |
| **K.A.R.E.N.** | Contextual HUD Copilot | Rapid active-file & queue reader generating TL;DRs, immediate one-step commands, micro-actions, and high-signal alerts |
| **V.E.R.O.N.I.C.A.** | Containment, Sandboxing & Rollback | Point-in-time memory/task/file snapshots with one-click rollback, isolated `node:vm` sandbox execution with strict timeouts, and module quarantine |

---

## Architecture

```
[Browser HUD: Barge-In Voice (AEC + VAD) | Camera / Screen Share | Mindscape Ops Lab]
                                       │
                                       ▼
                        [Express Server (server.ts :3000)]
                                       │
                                       ▼
                [V.I.S.I.O.N. Orchestrator (src/agent.ts)] ◄──► [ContextManager & J.O.C.A.S.T.A.]
                     │                 │                 │
                     ▼                 ▼                 ▼
              [MindscapeService]  [ToolRegistry]   [Stores & FileManager]
            (AES-256-GCM, Nash,   (40+ tools,       (Memories, Tasks, Audit,
             Watchdog, Kinematics, SSRF Web, 3D,     Sandboxed Workspace)
             VM Sandbox, Rollback) Self-Heal)
                     │
                     ▼
             [RouterModelProvider (src/models.ts)]
              ├── Text / Tools ──► GroqProvider (openai/gpt-oss-20b)
              ├── Vision Frames ─► GeminiProvider (@google/genai)
              ├── Cloud Backup ──► NebiusProvider
              └── Offline / CI ──► MockModelProvider
```

---

## Main Differentiators
1. **Self-Healing Coding Loop (`self_heal_script`)**: Takes a V.E.R.O.N.I.C.A. snapshot -> executes code inside an isolated `node:vm` sandbox -> on runtime failure routes stderr to **U.** (trace analysis) and **U.L.T.R.O.N.** (root-cause critique) -> patches and re-verifies inside the sandbox, or rolls back cleanly if unrecoverable.
2. **Evidence-Backed Project Analysis (`analyze_project`)**: Separates **observed facts** (file counts, task statuses, inspected snippets) from **inferences** and explicit **unknowns**, with user-approved task creation.
3. **Orchestrated System Protocols (`src/protocols.ts`)**: Includes `full_mindscape_audit`, `veronica_quarantine_drill`, `edith_wargame`, `u_defrag_maintenance`, `morning_briefing`, `analyze_project`, `workspace_audit`, `system_diagnostics`, and `reset_session`.

---

## Security
- **Secret Redaction**: Sanitizes API keys, Bearer tokens, and credentials from logs and error responses (`[REDACTED]`).
- **Workspace Containment**: Strict path sanitization rejecting path traversal (`../`), absolute escapes, symlink escapes, and oversized files (> 10 MB).
- **SSRF Guard (`validateSafePublicUrl`)**: Blocks non-HTTP(S) schemes, embedded URL credentials, `localhost`, `127.0.0.1`, `169.254.169.254`, and RFC 1918 private network targets before web fetching.
- **VM Isolation & Public Demo Guard**: `V.E.R.O.N.I.C.A.` runs untrusted snippets inside a restricted `node:vm` context with bounded timeouts; `PUBLIC_DEMO_MODE=true` disables state-mutating endpoints and tools while enforcing per-IP rate limiting.

---

## Known Limitations & Disclosures
- **Runtime Storage**: Stores (`MemoryStore`, `TaskStore`, V.E.R.O.N.I.C.A. snapshots) reside in-memory per server process unless persisted to external storage; workspace documents are stored under `data/workspace`.
- **Cloud vs. Offline Routing**: Live Groq and Gemini inference require `GROQ_API_KEY` and `GEMINI_API_KEY` in `.env`. Without keys (or on transient API errors), `RouterModelProvider` transparently falls back to `MockModelProvider`.
- **Browser APIs**: Barge-in microphone VAD, Web Speech recognition, camera capture (`getUserMedia`), and screen sharing (`getDisplayMedia`) depend on modern browser permissions and HTTPS/localhost contexts.

---

## Quick Start

1. **Install Dependencies**:
   ```bash
   npm install
   ```

2. **Configure Environment**:
   ```bash
   cp .env.example .env
   ```
   Optional keys in `.env`:
   - `GROQ_API_KEY` (`GROQ_MODEL=openai/gpt-oss-20b`)
   - `GEMINI_API_KEY` (`GEMINI_MODEL=gemini-4-hydrogen` / `gemini-3.8-flash`)
   - `QLOO_API_KEY` (for Cultural Intelligence Studio)
   - `MODEL_PROVIDER=auto` (or `mock` for strict offline mode)

3. **Run Tests & Type Check**:
   ```bash
   npm test
   npm run lint
   ```

4. **Launch Development Server**:
   ```bash
   npm run dev
   ```
   Open in your browser at: **`http://127.0.0.1:3000`**

5. **Production Build**:
   ```bash
   npm run build
   npm start
   ```

---

## Project Structure
```
jarvis-nexus/
├── server.ts                  # Express server, API routes & workspace seeding (:3000)
├── public/
│   └── index.html             # V.I.S.I.O.N. Mindscape HUD (voice barge-in, vision, ops lab)
├── src/
│   ├── agent.ts               # V.I.S.I.O.N. Core Orchestrator & @agent routing
│   ├── config.ts              # Environment configuration & model validation
│   ├── context.ts             # Prompt context assembly & budgeting
│   ├── fileManager.ts         # Sandboxed workspace file manager
│   ├── geminiProvider.ts      # @google/genai multimodal vision & tool adapter
│   ├── groqProvider.ts        # OpenAI-compatible Groq adapter (gpt-oss-20b)
│   ├── mindscape.ts           # 10-AI capabilities (vault, Nash, Monte Carlo, watchdog, IK, VM, rollback)
│   ├── models.ts              # RouterModelProvider, NebiusProvider & MockModelProvider
│   ├── protocols.ts           # System & Mindscape protocol engine
│   ├── qloo.ts                # Qloo Cultural Intelligence API v2 handlers
│   ├── security.ts            # Secret redaction & Public Demo guard
│   ├── stores.ts              # MemoryStore, TaskStore, SkillRegistry, AuditManager, TelemetryManager
│   ├── tools.ts               # ToolRegistry (40+ registered tools)
│   └── webAndSelfHeal.ts      # SSRF-safe web extractor, build123d/Three.js codegen & self-healing loop
├── tests/
│   └── mindscape.test.ts      # Unit & HTTP integration test suite
├── docs/                      # Architecture, runbooks & guides
└── package.json
```

---

## Hardening & Core Safeguards
- **Core Self Identity (`server/core/CoreBrainMemory.ts`, `src/mindscape.ts`)**: Persistent Core Self layer (`core_self` table) above all 24 faces with cross-face memory continuity and routing lock (`evaluateFaceRoutingLock`) logging every switch (`from`, `to`, `reason`, `timestamp`).
- **Emergency Engine Hardening (`src/voiceEmergencyEngine.ts`)**: STT confidence gate for critical repairs (breathing/consciousness danger acts and confirms in parallel), triage-not-diagnose output filter, Nigeria `112` default, and `GET /api/mindscape/emergency/audit` export.
- **Two-Stage J.O.C.A.S.T.A. Safety (`src/lib/jocasta.ts`)**: `classifySafety()` (12 legal categories, framing/consent/intent/confidence, adversarial fiction/roleplay/emergency bypass detection, #11 child sexual content zero-exception) paired with `respondSafety()` (hard refuse, partial refuse with legal alternative, or one clarifying question when low-confidence).
- **Epistemic Truth & Uncertainty (`src/epistemic.ts`, `src/webAndSelfHeal.ts`)**: Internal `memory` / `searched` / `inferred` / `unknown` tags map to natural spoken phrases (`"I remember"`, `"I just checked"`, `"I'm guessing"`, `"I don't know"`), uncertainty wording is preserved by sanitization, and search payloads carry `source`, `date`, and `epistemicTag: "searched"` metadata for the HUD.
- **Engine Tiers & Health Tracking (`src/engineHealth.ts`)**: Tier 0 (`memory`, `safety`, `voice`, `core`) protected from disabling; Tier 1 (`search`, `emergency`); Tier 2 (`home`, `builder`, `wearable`, `hologram`) wrapped in fault isolation. Exposed via `GET /api/mindscape/engines/health`.
- **Privacy & Multi-User Isolation (`server/core/CoreBrainMemory.ts`, `src/wsBridge.ts`)**: Strict `user_id = ?` scoping across SQLite queries, AES-256-GCM encryption at rest for `health_notes` (**requires `MINDSCAPE_VAULT_KEY` or `VAULT_PASSPHRASE` in production** — startup fails fast if both are missing; dev/test logs a loud warning and reports `vault` status on `GET /api/mindscape/engines/health`), automatic legacy plaintext migration to `enc:v1:` on read, encrypted snapshot imports, ciphertext preservation on key mismatch (never blanks data), expiring single-use recovery tokens, and WebSocket payload redaction.
- **Hardware Confirmation Gate (`src/hardwareGate.ts`, `server/hardware/HardwareSyncBridge.ts`, `src/agent.ts`, `server.ts`)**: Specific confirmation phrases per action (e.g., `"confirm unlock door"`, `"confirm delete file"`, `"confirm torch on"`) enforced in live chat and `POST /api/devices/command`, honest `"unknown"` status on acknowledgment timeout, and central `executeToolGuarded()` enforcing zero-tool sim-only mode for `U.L.T.R.O.N.` across all LLM, fast-path, and parallel paths (blocking `redteam_audit` and logging attempts).
- **Cognitive Core Separation (`src/cognitiveCore.ts`, `src/agent.ts`)**: Feelings (`fear`, `joy`, `disgust`, `love`) and senses are explicitly labeled `simulated: true`, influence tone only (never safety, memory, emergency, or hardware decisions), and enforce a live bond-loop cap suggesting real human support when high bond coincides with isolation signals.
- **Branding / IP Separation (`src/branding.ts`)**: Stable internal face IDs (`face_vision`, `face_jarvis`, etc.) decoupled from swappable theme packs (`mcu_default` and `original_neutral`).

## Render Deployment (Persistent Memory)
Free-tier Render web services use an ephemeral filesystem — **memory wipes on every redeploy**. To persist SQLite memory across deploys:
1. Upgrade the Render web service to a **paid instance** (Persistent Disk requires a paid instance).
2. Attach a **Persistent Disk** mounted at `/var/data`.
3. Set environment variables:
   - `MINDSCAPE_DB_PATH=/var/data/vision_core_memory.db`
   - `MINDSCAPE_VAULT_KEY` (required in production; never commit the value)
4. Verify `GET /health` returns `db_path`, `db_writable: true`, `memory_count`, and `vault_configured: true`.

## Connecting Real Hardware (ESP32 / Android) to Render WSS Bridge
1. Set `VISION_BRIDGE_TOKEN` in Render environment variables (env name only — keep the value secret).
2. Connect your ESP32 or Android WebSocket client over TLS to `wss://<your-render-host>/ws/hologram` passing the token (header `Authorization: Bearer <token>` or query `?token=<token>`).
3. Send a `register` JSON frame with `device_id`, `type` (`"esp32"` or `"android"`), `label`, and `capabilities`.
4. Handle incoming `DEVICE_COMMAND` / `command` frames and respond with `{ "type": "ack", "request_id": "...", "ok": true, "message": "..." }`. Missing acks report `websocket_ack_timeout` / `unknown` (no fake success).
5. Check live status on `GET /api/hub/status` (`bridge.connected`, `bridge.last_ack_at`, `bridge.devices`, `pending_confirmations`).

---

## License
Distributed under the MIT License. See `LICENSE` for details.
