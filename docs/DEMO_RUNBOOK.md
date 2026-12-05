# V.I.S.I.O.N. Mindscape — Demo Runbook

This runbook outlines the exact sequence, timing, narration, and recovery steps for demonstrating V.I.S.I.O.N. Mindscape on the Express + TypeScript HUD.

---

## Demo Timing & Sequence (0:00 – 3:30)

### 0:00 – 0:20 | Launch & Overview
- **Action:** Start the server with `npm run dev` and open `http://127.0.0.1:3000`.
- **What to Say:** "Meet V.I.S.I.O.N. Mindscape: a pure-software 10-AI autonomous assistant mesh and multimodal HUD powered by Node.js, TypeScript, Groq (`openai/gpt-oss-20b`), Google Gemini multimodal vision, and zero-dependency offline fallback."
- **What Appears on Screen:** Mindscape HUD showing the 10-entity target bar, live telemetry header, and active provider badge.

### 0:20 – 0:45 | Deterministic Tools, Memory & Calculator
- **Action:** Prompt: *"Calculate 1428 * 79 + 543"* then *"Remember that our target release date is October 25, 2026."* and *"What is our target release date?"*
- **What to Say:** "V.I.S.I.O.N. dispatches exact tool execution for math, structured memory, tasks, and workspace data without hallucinations."
- **What Appears on Screen:** Tool activity tags (`calculator`, `save_memory`, `search_memory`) and accurate outputs.

### 0:45 – 1:25 | Direct `@agent` Summoning (`@edith`, `@ultron`, `@veronica`)
- **Action:** Select `@edith` or prompt: *"@edith Solve a game theory payoff matrix and Nash equilibrium"*, then *"@ultron Run a red-team vulnerability critique on our workspace"*.
- **What to Say:** "Every Mindscape entity has specialized pure-software tools: E.D.I.T.H. solves Nash equilibria and Monte Carlo downside risks, while U.L.T.R.O.N. runs unfiltered red-team security audits."
- **What Appears on Screen:** Agent codename and pipeline tags (`E.D.I.T.H.`, `U.L.T.R.O.N.`) with structured audit and equilibrium tables/JSON.

### 1:25 – 2:05 | V.E.R.O.N.I.C.A. Snapshots & Self-Healing Sandbox Loop
- **Action:** Open **🛰️ Mindscape Ops** tab -> click **Create Snapshot**, then click **Run Self-Healing Sandbox**.
- **What to Say:** "Before executing generated code, V.E.R.O.N.I.C.A. snapshots memories, tasks, and workspace files. When a script fails in the isolated VM sandbox, U. classifies the traceback, U.L.T.R.O.N. diagnoses the root cause, and the loop patches and re-verifies."
- **What Appears on Screen:** Pipeline trace (`veronica_snapshot -> veronica_sandbox -> u_trace_inspector -> ultron_root_cause -> veronica_verify`) and verified result `42`.

### 2:05 – 2:45 | Multimodal Vision & Full-Duplex Voice Barge-In
- **Action:** Click **📷 Camera** / **🖥️ Screen** / **🖼️ Image**, attach a frame, and click **👁️ Inspect Now (U./K.A.R.E.N.)**; toggle **🎙️ Duplex Barge-In** to demonstrate live VAD interruption.
- **What to Say:** "Visual frames automatically route through Gemini multimodal vision when `GEMINI_API_KEY` is configured, or U.'s offline inspector otherwise. With Web Audio AEC and VAD active, speaking interrupts TTS and aborts in-flight requests mid-sentence."
- **What Appears on Screen:** Live preview strip, U. + K.A.R.E.N. inspection output, and real-time VAD energy bar.

### 2:45 – 3:30 | Protocols & Verification
- **Action:** Open **⚡ Protocols** tab -> click **🛰️ Full 10-AI Audit** or **🚀 Demo Flow**.
- **What to Say:** "All 10 entities coordinate cleanly in one-click protocols and pass our unit and HTTP integration test suite via `npm test`."

---

## Emergency Offline Demo (Failure Recovery Plan)

1. **If cloud API keys are missing or rate-limited:**
   - `RouterModelProvider` automatically falls back to `MockModelProvider`. You can also force offline mode explicitly with `MODEL_PROVIDER=mock npm run dev`.
2. **If workspace state gets cluttered during live testing:**
   - Open **🛰️ Mindscape Ops** and click **Rollback** on your baseline V.E.R.O.N.I.C.A. snapshot, or run **Reset Session** in **⚡ Protocols**.
3. **If server stops:**
   - Restart with `npm run dev` on port `3000`.
