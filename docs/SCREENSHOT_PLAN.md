# V.I.S.I.O.N. Mindscape — Screenshot Plan

This document defines the screenshot plan for documentation and presentation decks targeting the Express server at `http://127.0.0.1:3000`.

---

## Screenshot Specifications

### 1. Main Mindscape HUD & 10-AI Switcher
- **Screen to Show:** **💬 Mindscape HUD** tab (`http://127.0.0.1:3000`).
- **Action to Perform:** Send a prompt with `@edith` or `@ultron` and capture the response showing agent codename, pipeline tag, and tool badge.
- **Visible Information:** 10-entity switcher bar, active provider router badge, telemetry bar (`CPU`, `Temp`, `RAM`, `Speed`), and structured Markdown/JSON output.
- **What NOT to Show:** API keys, `.env` files, or private tokens.

### 2. Full-Duplex Barge-In & Multimodal Capture Strip
- **Screen to Show:** Top toolbar + visual media preview strip inside the HUD.
- **Action to Perform:** Attach an image or capture a live frame, then show the VAD energy indicator and **👁️ Inspect Now (U./K.A.R.E.N.)** analysis output.
- **Visible Information:** Thumbnail preview, U. + K.A.R.E.N. inspection message, and Duplex Barge-In toggle.

### 3. Mindscape Ops Lab
- **Screen to Show:** **🛰️ Mindscape Ops** tab.
- **Action to Perform:** Create a V.E.R.O.N.I.C.A. snapshot, run **Solve Prisoner's Dilemma Matrix**, and run **Run Self-Healing Sandbox**.
- **Visible Information:** Snapshot list with Rollback button, Nash equilibrium result (`Defect / Defect`), and self-healing pipeline steps (`veronica_snapshot -> ... -> veronica_verify`).

### 4. Encrypted Vault & Red-Team Audit
- **Screen to Show:** **J.A.R.V.I.S. AES-256-GCM Vault** and **U.L.T.R.O.N. Red-Team** cards.
- **Action to Perform:** Encrypt a sample string and run a workspace secret scan.
- **Visible Information:** Base64 AES-256-GCM token JSON and clean audit report.
- **What NOT to Show:** Real credentials or production secrets.

### 5. Workspace Intelligence & 3D Codegen
- **Screen to Show:** **📁 Workspace** tab (`financial_data.csv` inspection and generated `build123d` / Three.js script).
- **Action to Perform:** Click **Generate 3D Script**, then inspect the generated file in Workspace File Viewer.

### 6. System Protocols & Full 10-AI Audit
- **Screen to Show:** **⚡ Protocols** tab.
- **Action to Perform:** Run **🛰️ Full 10-AI Audit** or **☀️ Morning Briefing**.
- **Visible Information:** Consolidated multi-agent audit payload across V.E.R.O.N.I.C.A., J.A.R.V.I.S., U.L.T.R.O.N., U., D.U.M.-E., and K.A.R.E.N.

### 7. Test Suite & Type Verification
- **Screen to Show:** Terminal output from `npm test` and `npm run lint`.
- **Visible Information:** `8/8` passing TAP test summary and clean `tsc --noEmit` exit.

### 8. Repository Structure & Architecture Diagram
- **Screen to Show:** Project tree (`server.ts`, `public/index.html`, `src/*.ts`, `tests/mindscape.test.ts`, `docs/`) and architecture flow from `docs/ARCHITECTURE.md`.
